import {
  ALL_REPOSITORIES,
  type TaskPayload,
  TaskPayloadKind,
  populateSnapshotResumeSlackMetadata,
  restoreSnapshotResumeVisiblePromptFields,
} from '@roomote/types';
import { enqueueTask } from '@roomote/cloud-agents/server';
import { getRedis } from '@roomote/redis';

import { getSlackMessages, prependSlackMessages } from './slack-messages';
import { getSlackResumeLockKey } from './slack-resume-lock';

const SLACK_MESSAGE_QUEUE_PREFIX = 'slack:messages:';
const RESUME_LOCK_TTL_SECONDS = 30;

export interface SlackDrainSourceRun {
  id: number;
  taskId: string;
  slackThreadTs: string | null;
  snapshotId: string | null;
  payload: Record<string, unknown>;
  port: number | null;
}

export type SlackDrainResult =
  | {
      resumed: true;
      runId: number;
      taskId: string;
      messageCount: number;
    }
  | { resumed: false; reason: string };

export async function peekSlackMessageCount(runId: number): Promise<number> {
  const redis = getRedis();
  const key = `${SLACK_MESSAGE_QUEUE_PREFIX}${runId}`;
  return redis.llen(key);
}

export async function drainSlackMessagesToResumeRun(
  sourceRun: SlackDrainSourceRun,
  snapshotIdOverride?: string,
): Promise<SlackDrainResult> {
  if (!sourceRun.slackThreadTs) {
    return { resumed: false, reason: 'no_slack_thread' };
  }

  const snapshotId = snapshotIdOverride ?? sourceRun.snapshotId;

  if (!snapshotId) {
    return { resumed: false, reason: 'no_snapshot' };
  }

  const messageCount = await peekSlackMessageCount(sourceRun.id);

  if (messageCount === 0) {
    return { resumed: false, reason: 'no_pending_messages' };
  }

  const redis = getRedis();
  const threadTs = sourceRun.slackThreadTs;
  const lockKey = getSlackResumeLockKey(threadTs, sourceRun.taskId);
  const acquired = await redis.set(
    lockKey,
    '1',
    'EX',
    RESUME_LOCK_TTL_SECONDS,
    'NX',
  );

  if (!acquired) {
    return { resumed: false, reason: 'resume_lock_held' };
  }

  const payload = sourceRun.payload;
  const repo =
    typeof payload?.repo === 'string' ? payload.repo : ALL_REPOSITORIES;
  const environmentId =
    typeof payload?.environmentId === 'string'
      ? payload.environmentId
      : undefined;
  const selectedRepositories = Array.isArray(payload?.selectedRepositories)
    ? payload.selectedRepositories.filter(
        (repository): repository is string => typeof repository === 'string',
      )
    : undefined;
  const scopedSelectedRepositories =
    selectedRepositories && selectedRepositories.length > 0
      ? selectedRepositories
      : undefined;

  let messages: Awaited<ReturnType<typeof getSlackMessages>> = [];
  let resumeLaunch: Awaited<ReturnType<typeof enqueueTask>>;

  try {
    messages = await getSlackMessages(sourceRun.id);

    if (messages.length === 0) {
      await redis.del(lockKey);
      return { resumed: false, reason: 'no_pending_messages' };
    }

    const payload: TaskPayload<typeof TaskPayloadKind.SnapshotResume> = {
      repo,
      environmentId,
      selectedRepositories: scopedSelectedRepositories,
      port: sourceRun.port ?? undefined,
      sourceSnapshotId: snapshotId,
      sourceRunId: sourceRun.id,
      queuedSlackMessages: messages,
    };
    populateSnapshotResumeSlackMetadata(payload, {
      sourcePayload: sourceRun.payload,
      threadTs: sourceRun.slackThreadTs,
    });
    restoreSnapshotResumeVisiblePromptFields(payload, sourceRun.payload);

    const resumeActingUserId =
      [...messages].reverse().find((message) => message.userId)?.userId ?? null;

    resumeLaunch = await enqueueTask({
      task: {
        type: TaskPayloadKind.SnapshotResume,
        sourceSnapshotId: snapshotId,
        sourceRunId: sourceRun.id,
        payload,
      },
      actingUserId: resumeActingUserId,
    });
  } catch (error) {
    try {
      if (messages.length > 0) {
        await prependSlackMessages(sourceRun.id, messages);
      }
      await redis.del(lockKey);
    } catch {
      // no-op
    }
    throw error;
  }

  console.log(
    `[drainSlackMessagesToResumeRun] Created resume task run ${resumeLaunch.id} with ${messages.length} Slack message(s)`,
  );

  return {
    resumed: true,
    runId: resumeLaunch.id,
    taskId: resumeLaunch.taskId,
    messageCount: messages.length,
  };
}
