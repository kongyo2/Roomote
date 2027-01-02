import {
  ALL_REPOSITORIES,
  type TaskPayload,
  TaskPayloadKind,
  populateSnapshotResumeSlackMetadata,
  restoreSnapshotResumeVisiblePromptFields,
} from '@roomote/types';
import { enqueueTask } from '@roomote/cloud-agents/server';
import { getRedis } from '@roomote/redis';

import { peekLinearMessageCount } from './peek-linear-messages';
import { getLinearMessages } from './get-linear-messages';
import { prependLinearMessages } from './queue-linear-message';

export interface DrainSourceRun {
  id: number;
  linearSessionId: string | null;
  linearIssueId: string | null;
  linearOrganizationId: string | null;
  slackThreadTs: string | null;
  snapshotId: string | null;
  payload: Record<string, unknown>;
  port: number | null;
}

export type DrainResult =
  | {
      resumed: true;
      runId: number;
      taskId: string;
      messageCount: number;
    }
  | { resumed: false; reason: string };

const RESUME_LOCK_PREFIX = 'linear:resume-lock:';
const RESUME_LOCK_TTL_SECONDS = 30;

export async function drainLinearMessagesToResumeRun(
  sourceRun: DrainSourceRun,
  snapshotIdOverride?: string,
): Promise<DrainResult> {
  if (!sourceRun.linearSessionId) {
    return { resumed: false, reason: 'no_linear_session' };
  }

  const snapshotId = snapshotIdOverride ?? sourceRun.snapshotId;

  if (!snapshotId) {
    return { resumed: false, reason: 'no_snapshot' };
  }

  const messageCount = await peekLinearMessageCount(sourceRun.id);

  if (messageCount === 0) {
    return { resumed: false, reason: 'no_pending_messages' };
  }

  const redis = getRedis();
  const issueId = sourceRun.linearIssueId;

  if (issueId) {
    const lockKey = `${RESUME_LOCK_PREFIX}${issueId}`;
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
  const payloadForResume: TaskPayload<typeof TaskPayloadKind.SnapshotResume> = {
    repo,
    environmentId,
    selectedRepositories: scopedSelectedRepositories,
    port: sourceRun.port ?? undefined,
    sourceSnapshotId: snapshotId,
    sourceRunId: sourceRun.id,
  };
  populateSnapshotResumeSlackMetadata(payloadForResume, {
    sourcePayload: payload,
    threadTs: sourceRun.slackThreadTs,
  });
  restoreSnapshotResumeVisiblePromptFields(payloadForResume, payload);

  let messages: Awaited<ReturnType<typeof getLinearMessages>> = [];
  let resumeLaunch: Awaited<ReturnType<typeof enqueueTask>>;

  try {
    messages = await getLinearMessages(sourceRun.id);

    if (messages.length === 0) {
      if (issueId) {
        await redis.del(`${RESUME_LOCK_PREFIX}${issueId}`);
      }
      return { resumed: false, reason: 'no_pending_messages' };
    }

    payloadForResume.queuedLinearMessages = messages;

    const resumeActingUserId =
      [...messages].reverse().find((message) => message.userId)?.userId ?? null;

    resumeLaunch = await enqueueTask({
      task: {
        type: TaskPayloadKind.SnapshotResume,
        sourceSnapshotId: snapshotId,
        sourceRunId: sourceRun.id,
        payload: payloadForResume,
      },
      actingUserId: resumeActingUserId,
    });
  } catch (error) {
    try {
      if (messages.length > 0) {
        await prependLinearMessages(sourceRun.id, messages);
      }
      if (issueId) {
        await redis.del(`${RESUME_LOCK_PREFIX}${issueId}`);
      }
    } catch {
      // no-op
    }
    throw error;
  }

  console.log(
    `[drainLinearMessagesToResumeRun] Created resume task run ${resumeLaunch.id} with ${messages.length} Linear message(s)`,
  );

  return {
    resumed: true,
    runId: resumeLaunch.id,
    taskId: resumeLaunch.taskId,
    messageCount: messages.length,
  };
}
