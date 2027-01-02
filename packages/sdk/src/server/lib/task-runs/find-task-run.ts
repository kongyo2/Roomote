import type { RunTokenContext } from '@roomote/types';
import { isExitedRunStatus } from '@roomote/types';
import { db, taskRuns, eq } from '@roomote/db/server';

export const findTaskRun = async (id: number) =>
  db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, id),
  });

export const findTaskRunRuntimeState = async (id: number) =>
  db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, id),
    columns: {
      id: true,
      status: true,
      taskPhase: true,
      canceledAt: true,
      sleepAt: true,
      sleepRequestedAt: true,
      snapshotCreatedAt: true,
      snapshotFailedAt: true,
      error: true,
    },
  });

export const findTaskRunForAccess = async (id: number) =>
  db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, id),
    columns: { id: true },
  });

export const findTaskRunByRunTokenClaims = async ({
  runId,
}: Pick<RunTokenContext, 'runId'>) => {
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
    columns: { id: true, status: true },
  });

  if (!run || isExitedRunStatus(run.status)) {
    return null;
  }

  return { id: run.id };
};
