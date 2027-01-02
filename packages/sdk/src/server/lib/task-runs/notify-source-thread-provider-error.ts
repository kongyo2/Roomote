import {
  TASK_TURN_PROVIDER_ERROR_TEXT,
  formatMarkdownLink,
} from '@roomote/communication/chat-messages';
import { redactSecrets } from '@roomote/communication/redact-secrets';
import {
  type AcpPersistedEnvelope,
  type TerminalProviderError,
  asRecord,
  isAgentSafetyStop,
  getCommunicationChannelFromTaskPayload,
  getCommunicationMessageIdFromTaskPayload,
  getCommunicationProviderFromTaskPayload,
  getCommunicationServiceUrlFromTaskPayload,
  getCommunicationThreadIdFromTaskPayload,
  getFastAgentParentFromPayload,
  getTerminalProviderErrorFromMessageData,
  getModelFallbackNoticeFromMessageData,
} from '@roomote/types';
import {
  type Task,
  type TaskRun,
  db,
  and,
  eq,
  slackInstallations,
  taskRuns,
} from '@roomote/db/server';
import { getTaskUrl } from '@roomote/cloud-agents/server';
import { getRedis } from '@roomote/redis';
import { SlackNotifier } from '@roomote/slack';

import { createAgentMailCommunicationProviderFromRuntimeCredentials } from '../agentmail-communication';
import { createDiscordCommunicationProviderFromRuntimeCredentials } from '../discord-communication';
import { createTeamsCommunicationProviderFromRuntimeCredentials } from '../teams-communication';
import { createTelegramCommunicationProviderFromRuntimeCredentials } from '../telegram-communication';
import {
  appendTriedModels,
  escapeSlackMrkdwnText,
  formatChannelModelFallbackNotice,
  formatChannelProviderError,
} from './channel-provider-error-text';
import { resolveSlackTaskRunRouting } from './slack-task-run-routing';
import { enqueueFastAgentParentEvent } from '../fast-agent-parent-event-queue';

const TURN_PROVIDER_ERROR_CLAIM_KEY_PREFIX = 'turn-provider-error:';
const TURN_PROVIDER_ERROR_CLAIM_TTL_SECONDS = 7 * 24 * 60 * 60;

type NotifiedRun = TaskRun & { task: Task };

function getEnvelopeTerminalProviderError(
  envelope: AcpPersistedEnvelope,
): TerminalProviderError | null {
  return (
    getTerminalProviderErrorFromMessageData(asRecord(envelope.metadata)) ??
    getTerminalProviderErrorFromMessageData(asRecord(envelope.payload))
  );
}

function getClaimKey(input: { runId: number; ts: number }): string {
  return `${TURN_PROVIDER_ERROR_CLAIM_KEY_PREFIX}${input.runId}:${input.ts}`;
}

async function claimTurnProviderErrorNotification(input: {
  runId: number;
  ts: number;
}): Promise<boolean> {
  const claim = await getRedis().set(
    getClaimKey(input),
    '1',
    'EX',
    TURN_PROVIDER_ERROR_CLAIM_TTL_SECONDS,
    'NX',
  );

  return claim === 'OK';
}

async function releaseTurnProviderErrorNotification(input: {
  runId: number;
  ts: number;
}): Promise<void> {
  await getRedis().del(getClaimKey(input));
}

function buildMarkdownNotificationText(
  run: NotifiedRun,
  error: string,
  source: string,
  fallbackNotice: boolean,
): string {
  const taskUrl = getTaskUrl({
    taskId: run.taskId,
    utm: { campaign: run.payloadKind, source },
  });

  return [
    fallbackNotice ? error : TASK_TURN_PROVIDER_ERROR_TEXT,
    fallbackNotice ? null : `**Error details:** ${error}`,
    taskUrl ? formatMarkdownLink('Open the task', taskUrl) : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');
}

async function notifyTeams(
  run: NotifiedRun,
  error: string,
  fallbackNotice: boolean,
): Promise<boolean> {
  const provider =
    await createTeamsCommunicationProviderFromRuntimeCredentials();

  if (!provider) {
    console.warn(
      `[turnProviderError] Teams bot credentials are not configured, skipping notification for run ${run.id}`,
    );
    return false;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);
  const serviceUrl = getCommunicationServiceUrlFromTaskPayload(run.payload);

  if (!channelId || !serviceUrl) {
    console.warn(
      `[turnProviderError] Missing Teams conversation metadata for run ${run.id}, skipping notification`,
    );
    return false;
  }

  const threadId = getCommunicationThreadIdFromTaskPayload(run.payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(run.payload);
  const replyToMessageId = threadId ?? messageId;

  await provider.postMessage({
    channelId,
    serviceUrl,
    ...(threadId ? { threadId } : {}),
    ...(replyToMessageId ? { replyToMessageId } : {}),
    text: buildMarkdownNotificationText(run, error, 'teams', fallbackNotice),
    textFormat: 'markdown',
  });

  return true;
}

async function notifyThreadedMarkdownProvider(
  run: NotifiedRun,
  error: string,
  provider: 'discord' | 'telegram' | 'agentmail',
  fallbackNotice: boolean,
): Promise<boolean> {
  const adapter =
    provider === 'discord'
      ? await createDiscordCommunicationProviderFromRuntimeCredentials()
      : provider === 'agentmail'
        ? await createAgentMailCommunicationProviderFromRuntimeCredentials()
        : await createTelegramCommunicationProviderFromRuntimeCredentials();

  if (!adapter) {
    console.warn(
      `[turnProviderError] ${provider} bot credentials are not configured, skipping notification for run ${run.id}`,
    );
    return false;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);

  if (!channelId) {
    console.warn(
      `[turnProviderError] Missing ${provider} channel metadata for run ${run.id}, skipping notification`,
    );
    return false;
  }

  const threadId = getCommunicationThreadIdFromTaskPayload(run.payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(run.payload);

  await adapter.postMessage({
    channelId,
    ...(threadId ? { threadId } : {}),
    ...(!threadId && messageId ? { replyToMessageId: messageId } : {}),
    text: buildMarkdownNotificationText(run, error, provider, fallbackNotice),
    textFormat: 'markdown',
  });

  return true;
}

async function notifySlack(
  run: NotifiedRun,
  error: string,
  fallbackNotice: boolean,
): Promise<boolean> {
  const slackInstallation = await db.query.slackInstallations.findFirst({
    where: and(eq(slackInstallations.isActive, true)),
  });

  if (!slackInstallation) {
    console.warn(
      `[turnProviderError] No active Slack installation, skipping notification for run ${run.id}`,
    );
    return false;
  }

  const { channel, threadTs } = await resolveSlackTaskRunRouting(run);

  if (!channel) {
    console.warn(
      `[turnProviderError] No Slack channel found for run ${run.id}, skipping notification`,
    );
    return false;
  }

  const text = fallbackNotice
    ? error
    : `:warning: ${escapeSlackMrkdwnText(error)}`;

  const messageTs = await new SlackNotifier(
    slackInstallation.botAccessToken,
  ).postMessage({
    channel,
    thread_ts: threadTs ?? run.task.slackThreadTs ?? undefined,
    text,
    blocks: fallbackNotice
      ? [{ type: 'markdown', text }]
      : [{ type: 'section', text: { type: 'mrkdwn', text } }],
    unfurl_links: false,
    unfurl_media: false,
  });

  if (!messageTs) {
    console.warn(
      `[turnProviderError] Slack rejected the provider-error reply for run ${run.id}`,
    );
    return false;
  }

  return true;
}

async function notifySourceThreadOfTerminalProviderError(input: {
  runId: number;
  taskId: string;
  ts: number;
  errorSummary: string;
  modelsTried?: string[];
  preformatted?: boolean;
}): Promise<void> {
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, input.runId),
    with: { task: true },
  });

  if (!run || run.taskId !== input.taskId) {
    return;
  }

  const parent = getFastAgentParentFromPayload(run.payload);
  if (parent) {
    if (isAgentSafetyStop(input.errorSummary)) return;
    if (input.preformatted) return;
    const error = redactSecrets(input.errorSummary).trim();
    if (!error) return;

    await enqueueFastAgentParentEvent({
      parent,
      event: {
        type: 'task_turn_provider_error',
        taskId: run.taskId,
        runId: run.id,
        messageTs: input.ts,
        error: appendTriedModels(error, input.modelsTried),
        taskUrl: getTaskUrl({
          taskId: run.taskId,
          utm: {
            campaign: 'fast-delegation-provider-error',
            source: parent.conversation.surface,
          },
        }),
      },
    });
    console.log(
      `[turnProviderError] Queued provider error for Fast parent Session of run ${input.runId}`,
    );
    return;
  }

  const safeError = input.preformatted
    ? redactSecrets(input.errorSummary).trim()
    : formatChannelProviderError(input.errorSummary);

  if (!safeError) {
    return;
  }

  const error = appendTriedModels(safeError, input.modelsTried);
  const provider = run.task.slackThreadTs
    ? 'slack'
    : getCommunicationProviderFromTaskPayload(run.payload);

  if (!provider) {
    return;
  }

  if (!(await claimTurnProviderErrorNotification(input))) {
    return;
  }

  let delivered = false;
  const fallbackNotice = input.preformatted === true;

  try {
    switch (provider) {
      case 'slack':
        delivered = await notifySlack(run, error, fallbackNotice);
        break;
      case 'teams':
        delivered = await notifyTeams(run, error, fallbackNotice);
        break;
      case 'discord':
      case 'telegram':
      case 'agentmail':
        delivered = await notifyThreadedMarkdownProvider(
          run,
          error,
          provider,
          fallbackNotice,
        );
        break;
    }
  } finally {
    if (!delivered) {
      await releaseTurnProviderErrorNotification(input).catch(
        (releaseError: unknown) => {
          console.warn(
            `[turnProviderError] Failed to release the notification claim for run ${input.runId}: ${
              releaseError instanceof Error
                ? releaseError.message
                : String(releaseError)
            }`,
          );
        },
      );
    }
  }

  if (!delivered) {
    return;
  }

  console.log(
    `[turnProviderError] Reported provider error to ${provider} thread for run ${input.runId}`,
  );
}

export async function maybeNotifySourceThreadOfModelFallback(input: {
  runId: number;
  taskId: string;
  envelope: AcpPersistedEnvelope;
}): Promise<void> {
  const notice =
    getModelFallbackNoticeFromMessageData(asRecord(input.envelope.metadata)) ??
    getModelFallbackNoticeFromMessageData(asRecord(input.envelope.payload));
  if (!notice) return;

  const safeNotice = {
    ...notice,
    errorSummary: redactSecrets(notice.errorSummary).trim(),
  };
  const text = formatChannelModelFallbackNotice(notice);
  try {
    const run = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, input.runId),
      with: { task: true },
    });
    if (!run || run.taskId !== input.taskId) return;

    const parent = getFastAgentParentFromPayload(run.payload);
    if (parent) {
      await enqueueFastAgentParentEvent({
        parent,
        event: {
          type: 'task_model_fallback',
          taskId: run.taskId,
          runId: run.id,
          messageTs: input.envelope.ts,
          fallback: safeNotice,
          taskUrl: getTaskUrl({
            taskId: run.taskId,
            utm: {
              campaign: 'fast-delegation-model-fallback',
              source: parent.conversation.surface,
            },
          }),
        },
      });
      return;
    }

    await notifySourceThreadOfTerminalProviderError({
      runId: input.runId,
      taskId: input.taskId,
      ts: input.envelope.ts,
      errorSummary: text,
      preformatted: true,
    });
  } catch (error) {
    console.warn(
      `[modelFallback] Failed to notify the source thread for run ${input.runId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function maybeNotifySourceThreadOfTerminalProviderError(input: {
  runId: number;
  taskId: string;
  envelope: AcpPersistedEnvelope;
}): Promise<void> {
  const terminalError = getEnvelopeTerminalProviderError(input.envelope);

  if (!terminalError) {
    return;
  }

  try {
    await notifySourceThreadOfTerminalProviderError({
      runId: input.runId,
      taskId: input.taskId,
      ts: input.envelope.ts,
      ...terminalError,
    });
  } catch (error) {
    console.warn(
      `[turnProviderError] Failed to report provider error to the source thread for run ${input.runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
