import { z } from 'zod';

import {
  and,
  db,
  desc,
  eq,
  taskPullRequests,
  taskRuns,
} from '@roomote/db/server';
import { getRedis } from '@roomote/redis';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE,
  ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
  type SourceControlProvider,
  sourceControlProviderSchema,
} from '@roomote/types';

import { recordTaskMessageEnvelope } from './record-task-message-envelope';
import { notifyFastAgentParentOnPullRequestStatusChanged } from './notify-fast-agent-parent-on-pull-request-status-changed';

const STATUS_RECORDED_TTL_SECONDS = 30 * 24 * 60 * 60;

export const recordPrStatusChangeInTaskHistoryInputSchema = z.object({
  repository: z.string().min(1),
  prNumber: z.number().int().positive(),
  prTitle: z.string().default('untitled'),
  prUrl: z.string().min(1),
  targetBranch: z.string().trim().min(1).optional(),
  status: z.enum(['merged', 'closed']),
  actorLogin: z.string().default('someone'),
  sourceControlProvider: sourceControlProviderSchema.optional(),
});

export type RecordPrStatusChangeInTaskHistoryInput = z.infer<
  typeof recordPrStatusChangeInTaskHistoryInputSchema
>;

type RecordPrStatusChangeInTaskHistoryResult = {
  recordedTaskCount: number;
  reason?: string;
};

export function formatPullRequestReference({
  repository,
  prNumber,
  sourceControlProvider = 'github',
}: {
  repository: string;
  prNumber: number;
  sourceControlProvider?: SourceControlProvider;
}): string {
  switch (sourceControlProvider) {
    case 'gitlab':
      return `${repository}!${prNumber}`;
    case 'ado':
      return `${repository} PR ${prNumber}`;
    case 'github':
    case 'gitea':
    case 'bitbucket':
    default:
      return `${repository}#${prNumber}`;
  }
}

export function formatPrStatusChangeTaskHistoryText({
  repository,
  prNumber,
  prTitle,
  prUrl,
  status,
  actorLogin,
  sourceControlProvider = 'github',
}: Omit<RecordPrStatusChangeInTaskHistoryInput, never> & {
  sourceControlProvider?: SourceControlProvider;
}): string {
  const reference = formatPullRequestReference({
    repository,
    prNumber,
    sourceControlProvider,
  });

  return `${reference} (${prTitle}) was ${status} by ${actorLogin}\n${prUrl}`;
}

function buildStatusRecordedKey({
  sourceControlProvider,
  repository,
  prNumber,
  status,
  taskId,
}: {
  sourceControlProvider: string;
  repository: string;
  prNumber: number;
  status: 'merged' | 'closed';
  taskId: string;
}): string {
  return `pr-status-notification:recorded:${sourceControlProvider}:${encodeURIComponent(
    repository,
  )}#${prNumber}:${status}:${taskId}`;
}

export async function recordPrStatusChangeInTaskHistory(
  input: RecordPrStatusChangeInTaskHistoryInput,
): Promise<RecordPrStatusChangeInTaskHistoryResult> {
  const parsedInput = recordPrStatusChangeInTaskHistoryInputSchema.parse(input);
  const sourceControlProvider = parsedInput.sourceControlProvider ?? 'github';

  const prTaskLinks = await db.query.taskPullRequests.findMany({
    where: and(
      eq(taskPullRequests.sourceControlProvider, sourceControlProvider),
      eq(taskPullRequests.repository, parsedInput.repository),
      eq(taskPullRequests.prNumber, parsedInput.prNumber),
    ),
    columns: { taskId: true },
  });

  const taskIds = Array.from(new Set(prTaskLinks.map((link) => link.taskId)));

  if (taskIds.length === 0) {
    return { recordedTaskCount: 0, reason: 'no_linked_tasks' };
  }

  const text = formatPrStatusChangeTaskHistoryText({
    repository: parsedInput.repository,
    prNumber: parsedInput.prNumber,
    prTitle: parsedInput.prTitle,
    prUrl: parsedInput.prUrl,
    status: parsedInput.status,
    actorLogin: parsedInput.actorLogin,
    sourceControlProvider,
  });
  const redis = getRedis();

  let recordedTaskCount = 0;
  let claimedTaskCount = 0;
  let skippedAlreadyRecorded = 0;

  for (const taskId of taskIds) {
    const claimKey = buildStatusRecordedKey({
      sourceControlProvider,
      repository: parsedInput.repository,
      prNumber: parsedInput.prNumber,
      status: parsedInput.status,
      taskId,
    });
    const claim = await redis.set(
      claimKey,
      '1',
      'EX',
      STATUS_RECORDED_TTL_SECONDS,
      'NX',
    );

    if (claim !== 'OK') {
      skippedAlreadyRecorded += 1;
      continue;
    }

    claimedTaskCount += 1;

    try {
      const latestRun = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.taskId, taskId),
        orderBy: [desc(taskRuns.createdAt), desc(taskRuns.id)],
        columns: {
          id: true,
          taskId: true,
          payload: true,
          payloadKind: true,
        },
      });

      if (!latestRun) {
        await redis.del(claimKey).catch(() => undefined);
        continue;
      }

      await notifyFastAgentParentOnPullRequestStatusChanged({
        run: latestRun,
        pullRequest: {
          provider: sourceControlProvider,
          repository: parsedInput.repository,
          number: parsedInput.prNumber,
          title: parsedInput.prTitle,
          url: parsedInput.prUrl,
          targetBranch: parsedInput.targetBranch,
          status: parsedInput.status,
        },
        actorLogin: parsedInput.actorLogin,
      });

      await recordTaskMessageEnvelope({
        runId: latestRun.id,
        taskId,
        envelope: {
          ts: Date.now(),
          eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
          role: 'assistant',
          protocol: ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
          contentBlocks: [{ type: 'text', text }],
          metadata: {
            source: PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE,
            visibleInTranscript: true,
          },
          payload: {
            text,
            source: PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE,
            status: parsedInput.status,
            repository: parsedInput.repository,
            prNumber: parsedInput.prNumber,
            prUrl: parsedInput.prUrl,
            targetBranch: parsedInput.targetBranch,
            actorLogin: parsedInput.actorLogin,
          },
          visibleInTranscript: true,
        },
      });

      recordedTaskCount += 1;
    } catch (error) {
      await redis.del(claimKey).catch(() => undefined);
      throw error;
    }
  }

  if (recordedTaskCount === 0) {
    if (skippedAlreadyRecorded > 0 && claimedTaskCount === 0) {
      return { recordedTaskCount: 0, reason: 'already_recorded' };
    }

    return { recordedTaskCount: 0, reason: 'no_task_runs' };
  }

  return { recordedTaskCount };
}
