import type { TaskPayloadKind } from '@roomote/types';
import {
  db,
  desc,
  eq,
  isVisibleTask,
  inArray,
  taskRuns,
  tasks,
} from '@roomote/db/server';

export const TASK_SELECT_COLUMNS = {
  id: tasks.id,
  title: tasks.title,
  mode: tasks.mode,
  state: tasks.state,
  harness: tasks.harness,
  timestamp: tasks.timestamp,
  activityAt: tasks.activityAt,
  repositoryName: tasks.repositoryName,
};

interface LatestTaskRunSummary {
  id: number;
  taskId: string | null;
  type: TaskPayloadKind;
  status: string;
  taskPhase: string | null;
  error: string | null;
  environmentSetupState: string | null;
  firstAssistantOutputAt: Date | null;
  payload: unknown;
}

export const visibleTaskHistoryCondition = isVisibleTask();

export async function getLatestTaskRunsByTaskIds(
  taskIds: string[],
): Promise<Record<string, LatestTaskRunSummary>> {
  if (taskIds.length === 0) {
    return {};
  }

  const rows = await db
    .select({
      id: taskRuns.id,
      taskId: taskRuns.taskId,
      type: taskRuns.payloadKind,
      status: taskRuns.status,
      taskPhase: taskRuns.taskPhase,
      error: taskRuns.error,
      environmentSetupState: taskRuns.environmentSetupState,
      firstAssistantOutputAt: taskRuns.firstAssistantOutputAt,
      payload: taskRuns.payload,
    })
    .from(taskRuns)
    .where(inArray(taskRuns.taskId, taskIds))
    .orderBy(taskRuns.taskId, desc(taskRuns.id));

  const latestByTask = new Map<string, LatestTaskRunSummary>();

  for (const row of rows) {
    if (row.taskId && !latestByTask.has(row.taskId)) {
      latestByTask.set(row.taskId, row);
    }
  }

  return Object.fromEntries(latestByTask);
}

export function findLatestTaskRun<
  T extends Record<string, boolean> | undefined,
>(taskId: string, columns?: T) {
  return db.query.taskRuns.findFirst({
    where: eq(taskRuns.taskId, taskId),
    orderBy: desc(taskRuns.createdAt),
    ...(columns && { columns }),
  });
}

export function getTaskChannelBindings(taskId: string) {
  return db.query.tasks.findFirst({
    where: eq(tasks.id, taskId),
    columns: {
      slackChannelId: true,
      slackThreadTs: true,
      linearSessionId: true,
      linearIssueId: true,
      linearOrganizationId: true,
    },
  });
}
