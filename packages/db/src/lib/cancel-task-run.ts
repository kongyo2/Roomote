import { and, eq, inArray, isNull, not } from 'drizzle-orm';
import { RunStatus, exitedRunStatuses } from '@roomote/types';

import { db } from '../db';
import { taskRuns } from '../schema';
import { syncTaskStateFromRuns } from './sync-task-state';
import { markTaskStartParallelCountEndedAt } from './task-start-parallel-counts';

export async function cancelTaskRunDirect(params: {
  runId: number;
  error?: string;
}): Promise<boolean> {
  const endedAt = new Date();

  const [canceled] = await db.transaction(async (tx) => {
    const [run] = await tx
      .update(taskRuns)
      .set({
        status: RunStatus.Canceled,
        cancelRequestedAt: endedAt,
        canceledAt: endedAt,
        ...(params.error ? { error: params.error } : {}),
      })
      .where(
        and(
          eq(taskRuns.id, params.runId),
          isNull(taskRuns.sandboxServerUrl),
          not(
            inArray(
              taskRuns.status,
              exitedRunStatuses as unknown as RunStatus[],
            ),
          ),
        ),
      )
      .returning({ id: taskRuns.id, taskId: taskRuns.taskId });

    if (!run) {
      return [];
    }

    await syncTaskStateFromRuns(tx, run.taskId);

    await markTaskStartParallelCountEndedAt(tx, {
      runId: params.runId,
      endedAt,
    });

    return [true];
  });

  return Boolean(canceled);
}
