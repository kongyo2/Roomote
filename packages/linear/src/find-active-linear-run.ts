import {
  db,
  tasks,
  taskRuns,
  eq,
  and,
  inArray,
  isNull,
  desc,
} from '@roomote/db/server';
import { activeRunStatuses } from '@roomote/types';

import type { ActiveLinearTaskRunResult } from './types';

const ACTIVE_JOB_SELECTION = {
  id: taskRuns.id,
  status: taskRuns.status,
  machineId: taskRuns.machineId,
  taskId: taskRuns.taskId,
  linearSessionId: tasks.linearSessionId,
  linearOrganizationId: tasks.linearOrganizationId,
  result: taskRuns.result,
} as const;

export async function findActiveLinearTaskRun(
  linearSessionId: string,
  linearIssueId?: string,
): Promise<ActiveLinearTaskRunResult | null> {
  console.log(
    `[findActiveLinearTaskRun] Searching for active task run with session ${linearSessionId}`,
  );

  const [sessionMatch] = await db
    .select(ACTIVE_JOB_SELECTION)
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        eq(tasks.linearSessionId, linearSessionId),
        inArray(taskRuns.status, [...activeRunStatuses]),
        isNull(taskRuns.canceledAt),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  if (sessionMatch) {
    console.log(
      `[findActiveLinearTaskRun] Found active task run ${sessionMatch.id} by session (status: ${sessionMatch.status}, machine: ${sessionMatch.machineId ?? 'none'}, task: ${sessionMatch.taskId ?? 'none'})`,
    );
    return sessionMatch;
  }

  if (linearIssueId) {
    console.log(
      `[findActiveLinearTaskRun] No session match – falling back to issue ${linearIssueId}`,
    );

    const [issueMatch] = await db
      .select(ACTIVE_JOB_SELECTION)
      .from(taskRuns)
      .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
      .where(
        and(
          eq(tasks.linearIssueId, linearIssueId),
          inArray(taskRuns.status, [...activeRunStatuses]),
          isNull(taskRuns.canceledAt),
        ),
      )
      .orderBy(desc(taskRuns.createdAt))
      .limit(1);

    if (issueMatch) {
      console.log(
        `[findActiveLinearTaskRun] Found active task run ${issueMatch.id} by issue (status: ${issueMatch.status}, machine: ${issueMatch.machineId ?? 'none'}, task: ${issueMatch.taskId ?? 'none'})`,
      );
      return issueMatch;
    }
  }

  console.log(
    `[findActiveLinearTaskRun] No active task run found for session ${linearSessionId}`,
  );
  return null;
}

export async function findActiveLinearTaskRunByOrganization(
  linearOrganizationId: string,
): Promise<ActiveLinearTaskRunResult | null> {
  console.log(
    `[findActiveLinearTaskRunByOrganization] Searching for active task run in org ${linearOrganizationId}`,
  );

  const [activeRun] = await db
    .select(ACTIVE_JOB_SELECTION)
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        eq(tasks.linearOrganizationId, linearOrganizationId),
        inArray(taskRuns.status, [...activeRunStatuses]),
        isNull(taskRuns.canceledAt),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  if (activeRun) {
    console.log(
      `[findActiveLinearTaskRunByOrganization] Found active task run ${activeRun.id} (status: ${activeRun.status}, machine: ${activeRun.machineId ?? 'none'})`,
    );
    return activeRun;
  }

  console.log(
    `[findActiveLinearTaskRunByOrganization] No active task run found for org ${linearOrganizationId}`,
  );
  return null;
}
