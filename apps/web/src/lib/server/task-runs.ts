import {
  type RunStatus,
  type TaskPayload,
  type TaskPayloadKind,
  exitedRunStatuses,
  type SourceControlProvider,
} from '@roomote/types';
import {
  type TaskRun,
  type User,
  db,
  taskRuns,
  taskPullRequests,
  users,
  inArray,
  not,
  eq,
  and,
  desc,
  isNotNull,
} from '@roomote/db/server';

export type SimpleTaskRun = {
  id: number;
  payloadKind: TaskPayloadKind;
  payload: TaskPayload;
  status: RunStatus;
  taskPhase: string | null;
  firstAssistantOutputAt: Date | null;
  prRepo: string | null;
  prNumber: number | null;
};

type TaskPullRequestLink = {
  taskId: string;
  repository: string;
  prNumber: number;
  prUrl?: string;
  sourceControlProvider: SourceControlProvider;
};

export const getTaskPullRequestsByTaskId = async (
  taskIds: string[],
): Promise<
  Record<
    string,
    Array<Pick<TaskPullRequestLink, 'repository' | 'prNumber' | 'prUrl'>>
  >
> => {
  if (taskIds.length === 0) {
    return {};
  }

  const results = await db
    .select({
      taskId: taskPullRequests.taskId,
      repository: taskPullRequests.repository,
      prNumber: taskPullRequests.prNumber,
      prUrl: taskPullRequests.prUrl,
    })
    .from(taskPullRequests)
    .where(
      and(
        inArray(taskPullRequests.taskId, taskIds),
        isNotNull(taskPullRequests.repository),
        isNotNull(taskPullRequests.prNumber),
      ),
    )
    .orderBy(taskPullRequests.taskId, desc(taskPullRequests.detectedAt));

  const pullRequestsByTask = new Map<
    string,
    Array<Pick<TaskPullRequestLink, 'repository' | 'prNumber' | 'prUrl'>>
  >();

  for (const row of results) {
    if (!row.repository || row.prNumber === null) {
      continue;
    }

    const pullRequests = pullRequestsByTask.get(row.taskId) ?? [];
    if (!pullRequests.some((pr) => pr.prUrl === row.prUrl)) {
      pullRequests.push({
        repository: row.repository,
        prNumber: row.prNumber,
        prUrl: row.prUrl ?? undefined,
      });
      pullRequestsByTask.set(row.taskId, pullRequests);
    }
  }

  return Object.fromEntries(pullRequestsByTask);
};

export const getLatestTaskPullRequestsByTaskId = async (
  taskIds: string[],
): Promise<Record<string, TaskPullRequestLink>> => {
  if (taskIds.length === 0) {
    return {};
  }

  const results = await db
    .select({
      taskId: taskPullRequests.taskId,
      repository: taskPullRequests.repository,
      prNumber: taskPullRequests.prNumber,
      sourceControlProvider: taskPullRequests.sourceControlProvider,
    })
    .from(taskPullRequests)
    .where(
      and(
        inArray(taskPullRequests.taskId, taskIds),
        isNotNull(taskPullRequests.repository),
        isNotNull(taskPullRequests.prNumber),
      ),
    )
    .orderBy(
      taskPullRequests.taskId,
      desc(taskPullRequests.detectedAt),
      desc(taskPullRequests.createdAt),
    );

  const latestByTask = new Map<string, TaskPullRequestLink>();

  for (const row of results) {
    if (
      !latestByTask.has(row.taskId) &&
      row.repository &&
      row.prNumber !== null
    ) {
      latestByTask.set(row.taskId, {
        taskId: row.taskId,
        repository: row.repository,
        prNumber: row.prNumber,
        sourceControlProvider: row.sourceControlProvider,
      });
    }
  }

  return Object.fromEntries(latestByTask);
};

export const getLatestTaskRunsByTaskId = async (
  taskIds: string[],
): Promise<Record<string, SimpleTaskRun>> => {
  if (taskIds.length === 0) {
    return {};
  }

  const [results, taskPullRequestsByTaskId] = await Promise.all([
    db
      .select({
        id: taskRuns.id,
        taskId: taskRuns.taskId,
        payloadKind: taskRuns.payloadKind,
        payload: taskRuns.payload,
        status: taskRuns.status,
        taskPhase: taskRuns.taskPhase,
        firstAssistantOutputAt: taskRuns.firstAssistantOutputAt,
      })
      .from(taskRuns)
      .where(inArray(taskRuns.taskId, taskIds))
      .orderBy(taskRuns.taskId, desc(taskRuns.id)),
    getLatestTaskPullRequestsByTaskId(taskIds),
  ]);

  const latestByTask = new Map<string, SimpleTaskRun>();

  for (const row of results) {
    if (!latestByTask.has(row.taskId)) {
      const fallbackPr = taskPullRequestsByTaskId[row.taskId];

      latestByTask.set(row.taskId, {
        id: row.id,
        payloadKind: row.payloadKind,
        payload: row.payload,
        status: row.status,
        taskPhase: row.taskPhase,
        firstAssistantOutputAt: row.firstAssistantOutputAt,
        prRepo: fallbackPr?.repository ?? null,
        prNumber: fallbackPr?.prNumber ?? null,
      });
    }
  }

  return Object.fromEntries(latestByTask);
};

export type TaskRunDetail = TaskRun & {
  refetchInterval?: number;
  user: User | null;
  actingUser?: User | null;
};

export const findActiveSuccessorTaskRun = async (
  sourceRunId: number,
  _auth: { userId: string },
  taskId?: string | null,
): Promise<TaskRunDetail | null> => {
  const jobFilter = taskId
    ? and(eq(taskRuns.taskId, taskId), not(eq(taskRuns.id, sourceRunId)))
    : eq(taskRuns.sourceRunId, sourceRunId);

  const successor = await db.query.taskRuns.findFirst({
    where: and(
      jobFilter,
      not(inArray(taskRuns.status, [...exitedRunStatuses])),
    ),
    orderBy: [desc(taskRuns.id)],
  });

  if (!successor) {
    return null;
  }

  const actingUser = successor.actingUserId
    ? ((await db.query.users.findFirst({
        where: eq(users.id, successor.actingUserId),
      })) ?? null)
    : null;

  return {
    ...successor,
    user: actingUser,
    actingUser,
    refetchInterval: undefined,
  };
};
