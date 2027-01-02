import { and, eq, ne } from 'drizzle-orm';
import { RunStatus, type TaskState } from '@roomote/types';

import { type DatabaseOrTransaction } from '../db';
import { taskRuns, tasks } from '../schema';
import { createSessionStatusJudgmentRequest } from './session-status-judgments';
import { touchSessionForTask } from './sessions';

const NON_TERMINAL_RUN_STATUSES = new Set<RunStatus>([
  RunStatus.Pending,
  RunStatus.Dequeued,
  RunStatus.Processing,
  RunStatus.Preparing,
  RunStatus.Spawning,
  RunStatus.Connecting,
  RunStatus.Running,
  RunStatus.Idle,
]);

export type TaskStateRunInput = {
  id: number;
  status: RunStatus;
  startedAt: Date | null;
};

export function selectTaskStateRun(
  runs: TaskStateRunInput[],
): TaskStateRunInput | null {
  if (
    runs.length === 0 ||
    runs.some((run) => NON_TERMINAL_RUN_STATUSES.has(run.status))
  ) {
    return null;
  }

  const progressRuns = runs.filter(
    (run) => run.startedAt !== null || run.status === RunStatus.Completed,
  );
  const candidates = progressRuns.length > 0 ? progressRuns : runs;
  return candidates.reduce((latest, run) =>
    run.id > latest.id ? run : latest,
  );
}

function terminalRunStatusToTaskState(status: RunStatus): TaskState {
  switch (status) {
    case RunStatus.Failed:
      return 'failed';
    case RunStatus.Canceled:
      return 'canceled';
    default:
      return 'completed';
  }
}

export function deriveTaskStateFromRuns(
  runs: TaskStateRunInput[],
): TaskState | null {
  if (runs.length === 0) {
    return null;
  }

  const chosen = selectTaskStateRun(runs);
  if (!chosen) {
    return 'active';
  }

  return terminalRunStatusToTaskState(chosen.status);
}

export async function syncTaskStateFromRuns(
  tx: DatabaseOrTransaction,
  taskId: string,
): Promise<void> {
  await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .for('update');

  const runs = await tx
    .select({
      id: taskRuns.id,
      status: taskRuns.status,
      startedAt: taskRuns.startedAt,
    })
    .from(taskRuns)
    .where(eq(taskRuns.taskId, taskId));

  const nextState = deriveTaskStateFromRuns(runs);

  if (nextState === null) {
    return;
  }

  const [updatedTask] = await tx
    .update(tasks)
    .set({ state: nextState, updatedAt: new Date() })
    .where(and(eq(tasks.id, taskId), ne(tasks.state, nextState)))
    .returning({ id: tasks.id });

  const session = await touchSessionForTask(
    tx,
    taskId,
    Math.floor(Date.now() / 1000),
  );

  if (updatedTask && nextState !== 'active' && session) {
    const terminalRun = selectTaskStateRun(runs);
    if (terminalRun) {
      await createSessionStatusJudgmentRequest(tx, {
        sessionId: session.id,
        sourceEventId: `task-run:${terminalRun.id}:${nextState}`,
        sourceKind: 'task_terminal',
        state: 'pending',
      });
    }
  }
}
