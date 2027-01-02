import type { EnvironmentSetupState } from '@roomote/types';
import { and, db, taskRuns, eq, isNull } from '@roomote/db/server';

export async function updateTaskRunEnvironmentSetup(input: {
  runId: number;
  state: EnvironmentSetupState;
  completedAt?: Date;
}): Promise<void> {
  const { runId, state, completedAt } = input;

  const values = {
    environmentSetupState: state,
    ...(completedAt !== undefined
      ? { environmentSetupCompletedAt: completedAt }
      : {}),
  };

  const where =
    state === 'running'
      ? and(eq(taskRuns.id, runId), isNull(taskRuns.environmentSetupState))
      : eq(taskRuns.id, runId);

  await db.update(taskRuns).set(values).where(where);
}
