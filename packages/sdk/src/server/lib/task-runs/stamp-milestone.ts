import type { ComputeProviderLaunchMode } from '@roomote/types';
import { and, db, taskRuns, eq, isNull, sql } from '@roomote/db/server';

export const taskRunMilestoneFields = [
  'provisionStartedAt',
  'provisionReadyAt',
  'setupCompletedAt',
  'harnessStartedAt',
  'runtimeTaskStartedAt',
  'firstAssistantOutputAt',
] as const;

export type TaskRunMilestoneField = (typeof taskRunMilestoneFields)[number];

const milestoneColumns = {
  provisionStartedAt: taskRuns.provisionStartedAt,
  provisionReadyAt: taskRuns.provisionReadyAt,
  setupCompletedAt: taskRuns.setupCompletedAt,
  harnessStartedAt: taskRuns.harnessStartedAt,
  runtimeTaskStartedAt: taskRuns.runtimeTaskStartedAt,
  firstAssistantOutputAt: taskRuns.firstAssistantOutputAt,
} as const;

export async function stampTaskRunMilestone(input: {
  runId: number;
  field: TaskRunMilestoneField;
  at?: Date;
  launchMode?: ComputeProviderLaunchMode;
}): Promise<void> {
  const { runId, field, at = new Date(), launchMode } = input;
  const column = milestoneColumns[field];

  const updates: Record<string, unknown> = { [field]: at };

  if (launchMode !== undefined) {
    updates.launchMode = sql`COALESCE(${taskRuns.launchMode}, ${launchMode})`;
  }

  await db
    .update(taskRuns)
    .set(updates)
    .where(and(eq(taskRuns.id, runId), isNull(column)));
}
