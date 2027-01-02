import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import {
  type TaskPayload,
  bootingRunStatuses,
  RunStatus,
  TaskPayloadKind,
  isActivelyRunningTask,
  isExitedRunStatus,
  isResumableTaskPayloadKind,
  type SourceControlProvider,
  type FastAgentConversation,
} from '@roomote/types';

import { db } from '../db';
import { taskRuns, taskPullRequests } from '../schema';

export const DEFAULT_CONFLICT_RESOLUTION_IDLE_WINDOW_MS = 30 * 60 * 1000;

export interface ActiveGitHubBranchWork {
  runId: number;
  taskId: string;
  type: TaskPayloadKind;
  status: RunStatus;
  taskPhase: string | null;
  match: 'task_pull_request' | 'branch' | 'linked_work_item';
}

export interface ReusableGitHubPrFollowUpOwner extends ActiveGitHubBranchWork {
  delivery: 'attach' | 'resume';
}

export type ReusableGitHubIssueTaskOwner = Omit<
  ReusableGitHubPrFollowUpOwner,
  'match'
>;

const ACTIVE_WORK_STATUSES = [
  ...bootingRunStatuses,
  RunStatus.Running,
] as const;

const ACTIVE_WORK_COLUMNS = {
  runId: taskRuns.id,
  taskId: taskRuns.taskId,
  type: taskRuns.payloadKind,
  status: taskRuns.status,
  taskPhase: taskRuns.taskPhase,
} as const;

const REUSABLE_FOLLOW_UP_OWNER_COLUMNS = {
  id: taskRuns.id,
  ...ACTIVE_WORK_COLUMNS,
  payload: taskRuns.payload,
  snapshotId: taskRuns.snapshotId,
  sourceRunId: taskRuns.sourceRunId,
} as const;

const REUSABLE_FOLLOW_UP_OWNER_TYPES = [
  TaskPayloadKind.StandardTask,
  TaskPayloadKind.SlackAppMention,
  TaskPayloadKind.LinearAgentSession,
  TaskPayloadKind.SnapshotResume,
] as const;

const ACTIVE_PR_REVIEW_TYPES = [
  TaskPayloadKind.GithubPrReview,
  TaskPayloadKind.GithubPrReviewSync,
] as const;

type ActiveFollowUpOwnerCandidate = {
  id: number;
  taskId: string;
  type: TaskPayloadKind;
  status: RunStatus;
  taskPhase: string | null;
  payload: TaskPayload;
  snapshotId: string | null;
  sourceRunId: number | null;
};

type RunReuseMetadata = {
  id: number;
  type: TaskPayloadKind;
  payload: TaskPayload;
  snapshotId: string | null;
  sourceRunId: number | null;
};

function pickActiveWork(
  rows: Array<{
    runId: number;
    taskId: string;
    type: TaskPayloadKind;
    status: RunStatus;
    taskPhase: string | null;
  }>,
  match: ActiveGitHubBranchWork['match'],
): ActiveGitHubBranchWork | null {
  const activeRow = rows.find((row) =>
    isActivelyRunningTask(row.status, row.taskPhase),
  );

  if (!activeRow) {
    return null;
  }

  return {
    runId: activeRow.runId,
    taskId: activeRow.taskId,
    type: activeRow.type,
    status: activeRow.status,
    taskPhase: activeRow.taskPhase,
    match,
  };
}

export async function findActiveGitHubBranchWork({
  repoFullName,
  prNumber,
  branchName,
  sourceControlProvider = 'github',
  host,
}: {
  repoFullName: string;
  prNumber: number;
  branchName: string;
  sourceControlProvider?: SourceControlProvider;
  host?: string | null;
}): Promise<ActiveGitHubBranchWork | null> {
  const baseConditions = [
    inArray(taskRuns.status, [...ACTIVE_WORK_STATUSES]),
    isNull(taskRuns.canceledAt),
    ne(taskRuns.payloadKind, TaskPayloadKind.GithubPrConflictResolve),
  ] as const;

  const taskPullRequestRows = await db
    .select(ACTIVE_WORK_COLUMNS)
    .from(taskRuns)
    .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, taskRuns.taskId))
    .where(
      and(
        ...baseConditions,
        eq(taskPullRequests.sourceControlProvider, sourceControlProvider),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        ...(host
          ? [or(eq(taskPullRequests.host, host), isNull(taskPullRequests.host))]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(10);

  const taskPullRequestMatch = pickActiveWork(
    taskPullRequestRows,
    'task_pull_request',
  );

  if (taskPullRequestMatch) {
    return taskPullRequestMatch;
  }

  const branchRows = await db
    .select(ACTIVE_WORK_COLUMNS)
    .from(taskRuns)
    .where(
      and(
        ...baseConditions,
        payloadProviderCondition(sourceControlProvider),
        sql`${taskRuns.payload}->>'repo' = ${repoFullName}`,
        sql`(
          ${taskRuns.payload}->>'branch' = ${branchName}
          OR ${taskRuns.payload}->>'headRef' = ${branchName}
        )`,
        ...(host
          ? [
              sql`(
                ${taskRuns.payload}->>'sourceControlHost' = ${host}
                OR (
                  ${taskRuns.payload}->>'sourceControlHost' IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM ${taskPullRequests}
                    WHERE ${taskPullRequests.taskId} = ${taskRuns.taskId}
                      AND ${taskPullRequests.host} IS NOT NULL
                      AND ${taskPullRequests.host} <> ${host}
                  )
                )
              )`,
            ]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(10);

  return pickActiveWork(branchRows, 'branch');
}

function payloadProviderCondition(
  sourceControlProvider: SourceControlProvider,
) {
  return sql`COALESCE(NULLIF(${taskRuns.payload}->>'sourceControlProvider', ''), 'github') = ${sourceControlProvider}`;
}

export async function findReusableGitHubPrFollowUpOwner({
  repoFullName,
  prNumber,
  branchName,
  sourceControlProvider = 'github',
  host,
  repositoryId,
  fastAgentConversation,
}: {
  repoFullName: string;
  prNumber: number;
  branchName: string;
  sourceControlProvider?: SourceControlProvider;
  host?: string | null;
  repositoryId?: string | null;
  fastAgentConversation?: Pick<
    FastAgentConversation,
    'surface' | 'workspaceId' | 'conversationId'
  >;
}): Promise<ReusableGitHubPrFollowUpOwner | null> {
  const baseConditions = [
    isNull(taskRuns.canceledAt),
    inArray(taskRuns.payloadKind, [...REUSABLE_FOLLOW_UP_OWNER_TYPES]),
    ...(fastAgentConversation
      ? [
          sql`${taskRuns.payload}->'fastAgentParent'->'conversation'->>'surface' = ${fastAgentConversation.surface}`,
          sql`${taskRuns.payload}->'fastAgentParent'->'conversation'->>'workspaceId' = ${fastAgentConversation.workspaceId}`,
          sql`${taskRuns.payload}->'fastAgentParent'->'conversation'->>'conversationId' = ${fastAgentConversation.conversationId}`,
        ]
      : []),
  ];

  const taskPullRequestRows = await db
    .select(REUSABLE_FOLLOW_UP_OWNER_COLUMNS)
    .from(taskRuns)
    .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, taskRuns.taskId))
    .where(
      and(
        ...baseConditions,
        eq(taskPullRequests.sourceControlProvider, sourceControlProvider),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        ...(host
          ? [or(eq(taskPullRequests.host, host), isNull(taskPullRequests.host))]
          : []),
        ...(repositoryId
          ? [eq(taskPullRequests.repositoryId, repositoryId)]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt), desc(taskRuns.id));

  const taskPullRequestMatch = await pickReusableFollowUpOwner(
    taskPullRequestRows,
    'task_pull_request',
  );

  if (taskPullRequestMatch) {
    return taskPullRequestMatch;
  }

  if (!branchName) {
    return null;
  }

  if (repositoryId) {
    return null;
  }

  const branchRows = await db
    .select(REUSABLE_FOLLOW_UP_OWNER_COLUMNS)
    .from(taskRuns)
    .where(
      and(
        ...baseConditions,
        payloadProviderCondition(sourceControlProvider),
        sql`${taskRuns.payload}->>'repo' = ${repoFullName}`,
        sql`(
          ${taskRuns.payload}->>'branch' = ${branchName}
          OR ${taskRuns.payload}->>'headRef' = ${branchName}
        )`,
        ...(host
          ? [
              sql`(
                ${taskRuns.payload}->>'sourceControlHost' = ${host}
                OR (
                  ${taskRuns.payload}->>'sourceControlHost' IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM ${taskPullRequests}
                    WHERE ${taskPullRequests.taskId} = ${taskRuns.taskId}
                      AND ${taskPullRequests.host} IS NOT NULL
                      AND ${taskPullRequests.host} <> ${host}
                  )
                )
              )`,
            ]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt), desc(taskRuns.id));

  return pickReusableFollowUpOwner(branchRows, 'branch');
}

export async function findReusableGitHubIssueTaskOwner({
  repoFullName,
  issueNumber,
  sourceControlProvider = 'github',
  host,
}: {
  repoFullName: string;
  issueNumber: number;
  sourceControlProvider?: SourceControlProvider;
  host?: string | null;
}): Promise<ReusableGitHubIssueTaskOwner | null> {
  const issueIdentifier = String(issueNumber);
  const linkedWorkItemProvider =
    sourceControlProvider === 'gitlab' ||
    sourceControlProvider === 'gitea' ||
    sourceControlProvider === 'ado'
      ? sourceControlProvider
      : 'github';
  const linkedWorkItemMatch = JSON.stringify([
    {
      provider: linkedWorkItemProvider,
      identifier: issueIdentifier,
      repository: repoFullName,
    },
  ]);

  const rows = await db
    .select(REUSABLE_FOLLOW_UP_OWNER_COLUMNS)
    .from(taskRuns)
    .where(
      and(
        isNull(taskRuns.canceledAt),
        inArray(taskRuns.payloadKind, [...REUSABLE_FOLLOW_UP_OWNER_TYPES]),
        payloadProviderCondition(sourceControlProvider),
        sql`${taskRuns.payload}->>'repo' = ${repoFullName}`,
        sql`${taskRuns.payload}->'linkedWorkItems' @> ${linkedWorkItemMatch}::jsonb`,
        ...(host
          ? [
              sql`(
                ${taskRuns.payload}->>'sourceControlHost' = ${host}
                OR ${taskRuns.payload}->>'sourceControlHost' IS NULL
              )`,
            ]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt));

  const owner = await pickReusableFollowUpOwner(rows, 'linked_work_item');

  if (!owner) {
    return null;
  }

  return {
    runId: owner.runId,
    taskId: owner.taskId,
    type: owner.type,
    status: owner.status,
    taskPhase: owner.taskPhase,
    delivery: owner.delivery,
  };
}

export async function findActiveGitHubPrReviewTask({
  repoFullName,
  prNumber,
  headSha,
  sourceControlProvider,
  host,
}: {
  repoFullName: string;
  prNumber: number;
  headSha: string;
  sourceControlProvider?: SourceControlProvider;
  host?: string | null;
}): Promise<ActiveGitHubBranchWork | null> {
  const reviewRows = await db
    .select(ACTIVE_WORK_COLUMNS)
    .from(taskRuns)
    .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, taskRuns.taskId))
    .where(
      and(
        inArray(taskRuns.status, [...ACTIVE_WORK_STATUSES]),
        isNull(taskRuns.canceledAt),
        inArray(taskRuns.payloadKind, [...ACTIVE_PR_REVIEW_TYPES]),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        eq(taskPullRequests.prSha, headSha),
        ...(sourceControlProvider
          ? [eq(taskPullRequests.sourceControlProvider, sourceControlProvider)]
          : []),
        ...(host
          ? [or(eq(taskPullRequests.host, host), isNull(taskPullRequests.host))]
          : []),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(10);

  return pickActiveWork(reviewRows, 'task_pull_request');
}

async function fetchRunReuseMetadata(
  runId: number,
): Promise<RunReuseMetadata | null> {
  const row = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
    columns: {
      id: true,
      payloadKind: true,
      payload: true,
      snapshotId: true,
      sourceRunId: true,
    },
  });

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    type: row.payloadKind,
    payload: row.payload,
    snapshotId: row.snapshotId,
    sourceRunId: row.sourceRunId,
  };
}

async function isReusableFollowUpOwnerCandidate(
  row: ActiveFollowUpOwnerCandidate,
): Promise<boolean> {
  return isReusableFollowUpOwnerRun({
    id: row.id,
    type: row.type,
    payload: row.payload,
    snapshotId: row.snapshotId,
    sourceRunId: row.sourceRunId,
  });
}

async function fetchLatestReusableFollowUpOwnerRun(
  taskId: string,
): Promise<ActiveFollowUpOwnerCandidate | null> {
  const row = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.taskId, taskId),
    orderBy: [desc(taskRuns.createdAt), desc(taskRuns.id)],
    columns: {
      id: true,
      taskId: true,
      payloadKind: true,
      status: true,
      taskPhase: true,
      payload: true,
      snapshotId: true,
      sourceRunId: true,
    },
  });

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    taskId: row.taskId,
    type: row.payloadKind,
    status: row.status,
    taskPhase: row.taskPhase,
    payload: row.payload,
    snapshotId: row.snapshotId,
    sourceRunId: row.sourceRunId,
  };
}

async function isReusableFollowUpOwnerRun(
  run: RunReuseMetadata,
  visitedIds = new Set<number>(),
): Promise<boolean> {
  switch (run.type) {
    case TaskPayloadKind.StandardTask:
    case TaskPayloadKind.SlackAppMention:
    case TaskPayloadKind.LinearAgentSession:
      return true;
    case TaskPayloadKind.SnapshotResume: {
      const sourceRunId = run.sourceRunId;

      if (!sourceRunId || visitedIds.has(sourceRunId)) {
        return false;
      }

      visitedIds.add(sourceRunId);

      const sourceRun = await fetchRunReuseMetadata(sourceRunId);

      if (!sourceRun) {
        return false;
      }

      return isReusableFollowUpOwnerRun(sourceRun, visitedIds);
    }
    default:
      return false;
  }
}

async function pickReusableFollowUpOwner(
  rows: ActiveFollowUpOwnerCandidate[],
  match: ActiveGitHubBranchWork['match'],
): Promise<ReusableGitHubPrFollowUpOwner | null> {
  const seenTaskIds = new Set<string>();

  for (const row of rows) {
    if (seenTaskIds.has(row.taskId)) {
      continue;
    }

    seenTaskIds.add(row.taskId);

    const latestRun = await fetchLatestReusableFollowUpOwnerRun(row.taskId);

    if (!latestRun) {
      continue;
    }

    if (!(await isReusableFollowUpOwnerCandidate(latestRun))) {
      continue;
    }

    if (!isExitedRunStatus(latestRun.status)) {
      return {
        runId: latestRun.id,
        taskId: latestRun.taskId,
        type: latestRun.type,
        status: latestRun.status,
        taskPhase: latestRun.taskPhase,
        match,
        delivery: 'attach',
      };
    }

    if (
      latestRun.snapshotId &&
      isResumableTaskPayloadKind(latestRun.type) &&
      !isActivelyRunningTask(latestRun.status, latestRun.taskPhase)
    ) {
      return {
        runId: latestRun.id,
        taskId: latestRun.taskId,
        type: latestRun.type,
        status: latestRun.status,
        taskPhase: latestRun.taskPhase,
        match,
        delivery: 'resume',
      };
    }
  }

  return null;
}

export function hasRecentGitHubBranchCommit({
  latestCommitAt,
  now = new Date(),
  idleWindowMs = DEFAULT_CONFLICT_RESOLUTION_IDLE_WINDOW_MS,
}: {
  latestCommitAt?: Date | null;
  now?: Date;
  idleWindowMs?: number;
}): boolean {
  if (!latestCommitAt) {
    return false;
  }

  return now.getTime() - latestCommitAt.getTime() < idleWindowMs;
}
