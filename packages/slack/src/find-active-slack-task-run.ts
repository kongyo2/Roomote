import {
  db,
  tasks,
  taskRuns,
  getTableColumns,
  eq,
  and,
  inArray,
  isNull,
  desc,
} from '@roomote/db/server';
import { activeRunStatuses } from '@roomote/types';

import { slackDebug } from './logging';
import {
  getSlackTaskRunWorkspacePredicate,
  getSlackTrackedAliasTaskPredicate,
} from './slack-task-run-workspace-scope';

export type SlackTaskRunLookupScope =
  | {
      slackTeamId: string;
      taskId?: string;
      trackedAlias?: never;
    }
  | {
      taskId: string;
      slackTeamId?: string;
      trackedAlias?: never;
    }
  | {
      taskId: string;
      slackTeamId?: never;
      trackedAlias: {
        slackTeamId: string;
        channelId: string;
        threadTs: string;
      };
    };

export async function findActiveSlackTaskRun(
  slackThreadTs: string,
  scope: SlackTaskRunLookupScope,
) {
  slackDebug(
    `[findActiveSlackTaskRun] Searching for active task run in thread ${slackThreadTs}`,
  );

  const [activeRun] = await db
    .select(getTableColumns(taskRuns))
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        ...(scope.trackedAlias ? [] : [eq(tasks.slackThreadTs, slackThreadTs)]),
        ...(scope.taskId ? [eq(taskRuns.taskId, scope.taskId)] : []),
        ...(scope.slackTeamId
          ? [getSlackTaskRunWorkspacePredicate(scope.slackTeamId)]
          : []),
        ...(scope.trackedAlias
          ? [
              getSlackTrackedAliasTaskPredicate({
                taskId: scope.taskId,
                ...scope.trackedAlias,
              }),
            ]
          : []),
        inArray(taskRuns.status, [...activeRunStatuses]),
        isNull(taskRuns.canceledAt),
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  if (activeRun) {
    slackDebug(
      `[findActiveSlackTaskRun] Found active task run ${activeRun.id} (status: ${activeRun.status}, machine: ${activeRun.machineId}, task: ${activeRun.taskId})`,
    );
  } else {
    slackDebug(
      `[findActiveSlackTaskRun] No active task run found for thread ${slackThreadTs}`,
    );

    const [latestRun] = await db
      .select({
        id: taskRuns.id,
        status: taskRuns.status,
        machineId: taskRuns.machineId,
        taskId: taskRuns.taskId,
        createdAt: taskRuns.createdAt,
      })
      .from(taskRuns)
      .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
      .where(
        and(
          ...(scope.trackedAlias
            ? []
            : [eq(tasks.slackThreadTs, slackThreadTs)]),
          ...(scope.taskId ? [eq(taskRuns.taskId, scope.taskId)] : []),
          ...(scope.slackTeamId
            ? [getSlackTaskRunWorkspacePredicate(scope.slackTeamId)]
            : []),
          ...(scope.trackedAlias
            ? [
                getSlackTrackedAliasTaskPredicate({
                  taskId: scope.taskId,
                  ...scope.trackedAlias,
                }),
              ]
            : []),
          isNull(tasks.deletedAt),
        ),
      )
      .orderBy(desc(taskRuns.createdAt))
      .limit(1);

    if (latestRun) {
      slackDebug(
        `[findActiveSlackTaskRun] Latest task run in thread ${slackThreadTs}: id=${latestRun.id} status=${latestRun.status} machineId=${latestRun.machineId ?? 'null'} taskId=${latestRun.taskId ?? 'null'} createdAt=${latestRun.createdAt}`,
      );
    } else {
      slackDebug(
        `[findActiveSlackTaskRun] No task runs at all found for thread ${slackThreadTs}`,
      );
    }
  }

  return activeRun ?? null;
}
