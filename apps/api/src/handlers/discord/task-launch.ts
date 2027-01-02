import {
  ALL_REPOSITORIES,
  buildFastAgentChildTaskMetadata,
  TaskPayloadKind,
  type FastAgentParent,
  type QueuedCommunicationMessage,
  type TaskInitiator,
  type TaskSpec,
} from '@roomote/types';
import { db, environments, eq, sql, taskRuns, tasks } from '@roomote/db/server';
import {
  enqueueTask,
  getTaskUrl,
  selectDiscordForumTag,
  type RoutingWorkspace,
} from '@roomote/cloud-agents/server';
import {
  isDiscordUnknownMessageError,
  type DiscordCommunicationProvider,
  type DiscordTaskThread,
} from '@roomote/communication/discord-provider';
import type { DiscordEventCommunicationMetadata } from '@roomote/communication/discord-event';
import { getRedis } from '@roomote/redis';

import { buildCommunicationTaskThreadName } from '../tasks/communication-task-thread.js';
import {} from './replies.js';
import {
  discordTaskAcknowledgementText,
  discordTaskButtons,
} from './task-messages.js';

const DISCORD_THREAD_TYPES = new Set([10, 11, 12]);
const DISCORD_ROOT_TASK_CHANNEL_TYPES = new Set([0, 5, 15, 16]);
const DISCORD_MESSAGE_ANCHORED_CHANNEL_TYPES = new Set([0, 5]);
const DISCORD_PENDING_TASK_THREAD_PREFIX = 'discord:pending_task_thread:';
const DISCORD_PENDING_TASK_THREAD_TTL_SECONDS = 24 * 60 * 60;

type DiscordReactionTarget = {
  channelId: string;
  messageId: string;
};

function resolveDiscordOriginReactionTarget(input: {
  channel: DiscordChannelContext;
  metadata: DiscordEventCommunicationMetadata;
}): DiscordReactionTarget | null {
  const messageId = input.metadata.communicationAnchorMessageId;
  if (!messageId) {
    return null;
  }
  return {
    channelId: input.channel.channelId,
    messageId,
  };
}

async function persistDiscordReactionTarget(input: {
  runId: number;
  reaction: DiscordReactionTarget;
}): Promise<void> {
  const patch = JSON.stringify({
    discordReactionChannelId: input.reaction.channelId,
    discordReactionMessageId: input.reaction.messageId,
  });
  await db
    .update(taskRuns)
    .set({
      payload: sql`coalesce(${taskRuns.payload}, '{}'::jsonb) || ${patch}::jsonb`,
    })
    .where(eq(taskRuns.id, input.runId));
}

export type DiscordChannelContext = {
  channelId: string;
  channelName: string;
  channelType: number;
  guildId?: string;
  parentChannelId?: string;
  isDirectMessage: boolean;
  isThread: boolean;
};

export type DiscordWorkspaceSelection = {
  environmentId?: string;
  repoForPayload: string;
  workspaceDisplayName: string;
};

export async function resolveDiscordChannelContext(
  provider: DiscordCommunicationProvider,
  channelId: string,
): Promise<DiscordChannelContext> {
  const channel = await provider.getChannel(channelId);
  const isThread = DISCORD_THREAD_TYPES.has(channel.type);
  return {
    channelId: channel.id,
    channelName: channel.name,
    channelType: channel.type,
    ...(channel.guildId ? { guildId: channel.guildId } : {}),
    ...(isThread && channel.parentId
      ? { parentChannelId: channel.parentId }
      : {}),
    isDirectMessage: channel.type === 1 || channel.type === 3,
    isThread,
  };
}

export function discordMetadataForChannel(input: {
  channel: DiscordChannelContext;
  messageId: string;
  anchorMessageId?: string;
}): DiscordEventCommunicationMetadata {
  return {
    communicationProvider: 'discord',
    communicationChannelId:
      input.channel.parentChannelId ?? input.channel.channelId,
    ...(input.channel.parentChannelId
      ? { communicationThreadId: input.channel.channelId }
      : {}),
    communicationMessageId: input.messageId,
    ...(input.channel.guildId
      ? { communicationGuildId: input.channel.guildId }
      : {}),
    ...(input.anchorMessageId
      ? { communicationAnchorMessageId: input.anchorMessageId }
      : {}),
  };
}

export async function resolveDiscordWorkspace(
  workspace: RoutingWorkspace,
): Promise<DiscordWorkspaceSelection | null> {
  if (workspace.type === 'all_repositories') {
    return {
      repoForPayload: ALL_REPOSITORIES,
      workspaceDisplayName: 'all repos',
    };
  }
  const environment = await db.query.environments.findFirst({
    where: eq(environments.id, workspace.id),
    columns: { id: true, name: true, config: true },
  });
  if (!environment) return null;
  const config = environment.config as {
    repositories?: Array<{ repository: string }>;
  };
  const firstRepo = config.repositories?.[0]?.repository;
  if (!firstRepo) return null;
  return {
    environmentId: environment.id,
    repoForPayload: firstRepo,
    workspaceDisplayName: environment.name,
  };
}

function taskThreadParentId(input: {
  channel: DiscordChannelContext;
  forceNewThread?: boolean;
}): string | null {
  if (!input.channel.guildId) return null;
  if (
    input.forceNewThread &&
    input.channel.isThread &&
    input.channel.parentChannelId
  ) {
    return input.channel.parentChannelId;
  }
  return !input.channel.isThread &&
    DISCORD_ROOT_TASK_CHANNEL_TYPES.has(input.channel.channelType)
    ? input.channel.channelId
    : null;
}

function pendingTaskThreadKey(sourceEventId: string): string {
  return `${DISCORD_PENDING_TASK_THREAD_PREFIX}${sourceEventId}`;
}

function parsePendingTaskThread(
  value: string | null,
  parentChannelId: string,
): DiscordTaskThread | null {
  if (!value) return null;
  try {
    const thread = JSON.parse(value) as Partial<DiscordTaskThread>;
    if (
      typeof thread.channelId !== 'string' ||
      !thread.channelId ||
      thread.parentChannelId !== parentChannelId ||
      typeof thread.name !== 'string' ||
      !thread.name ||
      (thread.kind !== 'thread' && thread.kind !== 'forum_post') ||
      (thread.messageId !== undefined && typeof thread.messageId !== 'string')
    ) {
      return null;
    }
    return thread as DiscordTaskThread;
  } catch {
    return null;
  }
}

async function findPendingTaskThread(
  sourceEventId: string,
  parentChannelId: string,
): Promise<DiscordTaskThread | null> {
  return parsePendingTaskThread(
    await getRedis().get(pendingTaskThreadKey(sourceEventId)),
    parentChannelId,
  );
}

async function rememberPendingTaskThread(
  sourceEventId: string,
  thread: DiscordTaskThread,
): Promise<void> {
  await getRedis().set(
    pendingTaskThreadKey(sourceEventId),
    JSON.stringify(thread),
    'EX',
    DISCORD_PENDING_TASK_THREAD_TTL_SECONDS,
  );
}

async function forgetPendingTaskThread(sourceEventId: string): Promise<void> {
  await getRedis().del(pendingTaskThreadKey(sourceEventId));
}

async function alignProvisionalTaskThreadName(input: {
  provider: DiscordCommunicationProvider;
  thread: DiscordTaskThread;
  provisionalName: string;
}): Promise<DiscordTaskThread> {
  if (input.thread.name === input.provisionalName) {
    return input.thread;
  }
  try {
    await input.provider.editChannel({
      channelId: input.thread.channelId,
      name: input.provisionalName,
    });
    return { ...input.thread, name: input.provisionalName };
  } catch (error) {
    console.warn(
      `[discord] Failed to set provisional task thread name for ${input.thread.channelId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return input.thread;
  }
}

async function reserveDiscordAnchoredThread(input: {
  provider: DiscordCommunicationProvider;
  queuedMessage: QueuedCommunicationMessage;
  metadata: DiscordEventCommunicationMetadata;
  channel: DiscordChannelContext;
  forceNewThread?: boolean;
}): Promise<DiscordTaskThread | null> {
  const parentId = taskThreadParentId(input);
  if (!parentId) return null;
  const provisionalName = buildCommunicationTaskThreadName(
    input.queuedMessage.text,
  );
  const existing = await findPendingTaskThread(
    input.queuedMessage.ts,
    parentId,
  );
  if (existing) {
    const aligned = await alignProvisionalTaskThreadName({
      provider: input.provider,
      thread: existing,
      provisionalName,
    });
    if (aligned !== existing) {
      await rememberPendingTaskThread(input.queuedMessage.ts, aligned);
    }
    return aligned;
  }
  const anchorMessageId =
    !input.channel.isThread &&
    DISCORD_MESSAGE_ANCHORED_CHANNEL_TYPES.has(input.channel.channelType)
      ? input.metadata.communicationAnchorMessageId
      : undefined;
  if (!anchorMessageId) return null;
  let thread: DiscordTaskThread;
  try {
    thread = await input.provider.createThreadFromMessage({
      channelId: parentId,
      messageId: anchorMessageId,
      name: provisionalName,
    });
  } catch (error) {
    if (isDiscordUnknownMessageError(error)) return null;
    throw error;
  }
  thread = await alignProvisionalTaskThreadName({
    provider: input.provider,
    thread,
    provisionalName,
  });
  await rememberPendingTaskThread(input.queuedMessage.ts, thread);
  return thread;
}

export async function launchDiscordTask(input: {
  provider: DiscordCommunicationProvider;
  launchOwnerUserId?: string;
  initiator?: TaskInitiator;
  visibleInTranscript?: boolean;
  agentPromptText?: string;
  queuedMessage: QueuedCommunicationMessage;
  metadata: DiscordEventCommunicationMetadata;
  channel: DiscordChannelContext;
  workspace: DiscordWorkspaceSelection;
  forceNewThread?: boolean;
  model?: string;
  fastAgentSessionId?: string;
  fastAgentParent?: FastAgentParent;
  beforeEnqueueKickoff?: (task: {
    taskId: string;
    taskUrl?: string;
  }) => Promise<void>;
  intakeAckPinned?: boolean;
}) {
  let createdThread: DiscordTaskThread | null = null;
  const parentId = taskThreadParentId(input);
  if (parentId) {
    const initialText = `Task request from ${input.queuedMessage.user}:\n\n${input.queuedMessage.text}`;
    createdThread = await reserveDiscordAnchoredThread(input);
    if (!createdThread) {
      createdThread = await input.provider.reserveTaskThread({
        channelId: parentId,
        name: buildCommunicationTaskThreadName(input.queuedMessage.text),
        initialText,
        selectForumTag: async (availableTags) =>
          (
            await selectDiscordForumTag({
              taskDescription: input.queuedMessage.text,
              availableTags,
              tracking: { userId: input.launchOwnerUserId },
            })
          )?.tagId ?? null,
      });
      await rememberPendingTaskThread(input.queuedMessage.ts, createdThread);
    }

    const completedThread = await input.provider.completeTaskThread({
      thread: createdThread,
      initialText,
    });
    if (completedThread !== createdThread) {
      createdThread = completedThread;
      await rememberPendingTaskThread(input.queuedMessage.ts, createdThread);
    }
  }

  const communicationChannelId =
    createdThread?.parentChannelId ?? input.metadata.communicationChannelId;
  const communicationThreadId =
    createdThread?.channelId ?? input.metadata.communicationThreadId;
  const communicationMessageId =
    createdThread?.messageId ?? input.metadata.communicationMessageId;
  const originReaction = resolveDiscordOriginReactionTarget({
    channel: input.channel,
    metadata: input.metadata,
  });
  let reactionTarget: DiscordReactionTarget | null =
    originReaction ??
    (createdThread?.messageId
      ? {
          channelId: createdThread.channelId,
          messageId: createdThread.messageId,
        }
      : null);
  const task: Extract<TaskSpec, { type: typeof TaskPayloadKind.StandardTask }> =
    {
      type: TaskPayloadKind.StandardTask,
      payload: {
        repo: input.workspace.repoForPayload,
        ...(input.workspace.environmentId
          ? { environmentId: input.workspace.environmentId }
          : {}),
        description: input.queuedMessage.text,
        ...(input.agentPromptText?.trim()
          ? { agentPromptText: input.agentPromptText.trim() }
          : {}),
        ...(input.model
          ? { harnessModelOverrides: { 'opencode-server': input.model } }
          : {}),
        ...(input.queuedMessage.images?.length
          ? { images: input.queuedMessage.images }
          : {}),
        communicationProvider: 'discord',
        ...(input.fastAgentParent
          ? buildFastAgentChildTaskMetadata(input.fastAgentParent)
          : input.fastAgentSessionId
            ? { fastAgentSessionId: input.fastAgentSessionId }
            : {}),
        communicationChannelId,
        ...(input.metadata.communicationGuildId
          ? { communicationGuildId: input.metadata.communicationGuildId }
          : {}),
        ...(communicationThreadId ? { communicationThreadId } : {}),
        ...(communicationMessageId ? { communicationMessageId } : {}),
        communicationSourceEventId: input.queuedMessage.ts,
        ...(createdThread ? { discordTaskThread: true } : {}),
        ...(reactionTarget
          ? {
              discordReactionChannelId: reactionTarget.channelId,
              discordReactionMessageId: reactionTarget.messageId,
              ...(originReaction && input.intakeAckPinned
                ? { discordIntakeAckPending: true }
                : {}),
            }
          : {}),
        ...(input.visibleInTranscript !== undefined
          ? { visibleInTranscript: input.visibleInTranscript }
          : {}),
      },
    };

  const initiator: TaskInitiator | null =
    input.initiator ??
    (input.launchOwnerUserId
      ? { kind: 'user', userId: input.launchOwnerUserId }
      : null);
  if (!initiator) {
    throw new Error(
      'launchDiscordTask requires an initiator or a launch owner.',
    );
  }

  const titleThreadId = createdThread?.channelId;
  const beforeEnqueueKickoff = input.beforeEnqueueKickoff;

  let taskUrl: string | undefined;
  const launchResult = await enqueueTask(
    {
      task,
      initiator,
      workflow: 'standard',
      surface: 'discord',
      trigger: 'message',
    },
    {
      ...(initiator.kind === 'automation'
        ? {}
        : { launchClass: 'human' as const }),
      ...(titleThreadId
        ? {
            onEarlyTitleGenerated: async ({
              taskRun,
              title,
            }: {
              taskRun: { taskId: string };
              title: string;
            }) => {
              let canonicalTitle = title;
              let appliedTitle: string | null = null;
              for (let attempt = 0; attempt < 2; attempt += 1) {
                try {
                  await input.provider.editChannel({
                    channelId: titleThreadId,
                    name: buildCommunicationTaskThreadName(canonicalTitle),
                  });
                  appliedTitle = canonicalTitle;
                } catch (error) {
                  console.warn(
                    `[discord] Failed to rename task thread ${titleThreadId} with generated title: ${
                      error instanceof Error ? error.message : String(error)
                    }`,
                  );
                  if (!appliedTitle) {
                    throw error;
                  }
                  return;
                }

                const [latestTask] = await db
                  .select({ title: tasks.title })
                  .from(tasks)
                  .where(eq(tasks.id, taskRun.taskId))
                  .limit(1);
                if (!latestTask || latestTask.title === canonicalTitle) {
                  return;
                }
                canonicalTitle = latestTask.title;
              }
            },
          }
        : {}),
      ...(beforeEnqueueKickoff
        ? {
            beforeEnqueue: async (taskRun: { taskId: string }) => {
              taskUrl = getTaskUrl({
                taskId: taskRun.taskId,
                utm: { source: 'discord', campaign: 'discord.thread_start' },
              });
              await beforeEnqueueKickoff({
                taskId: taskRun.taskId,
                ...(taskUrl ? { taskUrl } : {}),
              });
            },
          }
        : {}),
    },
  );

  taskUrl ??= getTaskUrl({
    taskId: launchResult.taskId,
    utm: { source: 'discord', campaign: 'discord.thread_start' },
  });
  const acknowledgementMessage = {
    text: discordTaskAcknowledgementText({
      workspaceDisplayName: input.workspace.workspaceDisplayName,
      taskUrl,
    }),
    buttons: discordTaskButtons({ runId: launchResult.id, taskUrl }),
  };
  const acknowledgement = beforeEnqueueKickoff
    ? null
    : await input.provider.postMessage({
        channelId: communicationChannelId,
        ...(communicationThreadId ? { threadId: communicationThreadId } : {}),
        ...acknowledgementMessage,
      });

  if (!originReaction && acknowledgement?.messageId) {
    reactionTarget = {
      channelId: communicationThreadId ?? communicationChannelId,
      messageId: acknowledgement.messageId,
    };
    await persistDiscordReactionTarget({
      runId: launchResult.id,
      reaction: reactionTarget,
    }).catch((error) => {
      console.warn(
        `[discord] Failed to persist reaction target for run ${launchResult.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  if (createdThread) {
    await forgetPendingTaskThread(input.queuedMessage.ts).catch((error) => {
      console.warn(
        `[discord] Failed to clear pending task thread for event ${input.queuedMessage.ts}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  return {
    launchResult,
    taskUrl,
    acknowledgement,
    createdThread,
    metadata: {
      communicationProvider: 'discord' as const,
      communicationChannelId,
      ...(communicationThreadId ? { communicationThreadId } : {}),
      ...(communicationMessageId ? { communicationMessageId } : {}),
      ...(input.metadata.communicationGuildId
        ? { communicationGuildId: input.metadata.communicationGuildId }
        : {}),
    },
  };
}
