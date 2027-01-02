import {
  db,
  taskPullRequests,
  taskRuns,
  tasks,
  eq,
  and,
  inArray,
} from '@roomote/db/server';
import { RunStatus } from '@roomote/types';

import { LOG_PREFIX } from './constants';

export async function hasActiveResolutionRun(
  repoFullName: string,
  prNumber: number,
): Promise<boolean> {
  const activeStatuses = [RunStatus.Pending, RunStatus.Running];

  const existing = await db
    .select({ id: taskRuns.id })
    .from(tasks)
    .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, tasks.id))
    .innerJoin(taskRuns, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        eq(tasks.workflow, 'pr_conflict_resolve'),
        eq(taskPullRequests.sourceControlProvider, 'github'),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        inArray(taskRuns.status, activeStatuses),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    console.log(
      `${LOG_PREFIX} Active resolution job already exists for ${repoFullName}#${prNumber} — skipping`,
    );
    return true;
  }

  return false;
}
