import {
  RunStatus,
  getNotifySourceRunOnSettleFromPayload,
  isExitedRunStatus,
} from '@roomote/types';
import {
  type TaskRun,
  and,
  db,
  eq,
  recordTaskRunLifecycleEvent,
  sql,
  taskRuns,
} from '@roomote/db/server';

import { withSandboxServerRpcClient } from '../auth/sandbox-server-rpc';

const NOTIFIED_RESULT_KEY = 'sourceRunSettleNotifiedAt';

type SettledStatus =
  | RunStatus.Completed
  | RunStatus.Failed
  | RunStatus.Canceled
  | RunStatus.Idle;

type SourceRunTarget = Pick<
  TaskRun,
  'id' | 'taskId' | 'kind' | 'sourceRunId' | 'status' | 'sandboxServerUrl'
>;

async function resolveLaunchingSourceRun(
  run: TaskRun,
): Promise<SourceRunTarget | null> {
  let current: Pick<TaskRun, 'taskId' | 'kind' | 'sourceRunId'> = run;
  const visited = new Set<number>();

  while (current.sourceRunId && !visited.has(current.sourceRunId)) {
    visited.add(current.sourceRunId);
    const sourceRun = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, current.sourceRunId),
      columns: {
        id: true,
        taskId: true,
        kind: true,
        sourceRunId: true,
        status: true,
        sandboxServerUrl: true,
      },
    });

    if (!sourceRun) return null;
    if (sourceRun.taskId !== run.taskId) return sourceRun;

    if (current.kind !== 'fresh') return null;
    current = sourceRun;
  }

  return null;
}

function getSettleStatusLabel(status: SettledStatus): string {
  switch (status) {
    case RunStatus.Completed:
      return 'completed';
    case RunStatus.Failed:
      return 'failed';
    case RunStatus.Canceled:
      return 'was canceled';
    case RunStatus.Idle:
      return 'finished its turn and is now idle';
  }
}

function buildSettleNotificationPrompt(input: {
  taskId: string;
  taskTitle: string | null;
  status: SettledStatus;
  environmentSetupState: string | null;
  error: string | null;
}): string {
  const lines = [
    `Spawned task update: the task you launched (${input.taskTitle ? `"${input.taskTitle}", ` : ''}ID ${input.taskId}) ${getSettleStatusLabel(input.status)}.`,
  ];

  if (input.environmentSetupState) {
    lines.push(
      `Its environment setup state is: ${input.environmentSetupState.replace(/_/g, ' ')}.`,
    );
  }

  if (input.error) {
    lines.push(`Reported error: ${input.error}`);
  }

  lines.push(
    `Use the Roomote MCP tool \`mcp__roomote__manage_tasks\` with action "get_summary" or "get_messages" and taskId ${input.taskId} for the full outcome, then continue your workflow. This is an automated platform notification, not a user message.`,
  );

  return lines.join('\n');
}

export async function notifySourceRunOnSettle(
  run: TaskRun,
  status: SettledStatus,
  taskTitle?: string | null,
): Promise<void> {
  try {
    if (
      !run.sourceRunId ||
      !getNotifySourceRunOnSettleFromPayload(run.payload)
    ) {
      return;
    }

    const sourceRun = await resolveLaunchingSourceRun(run);

    if (
      !sourceRun ||
      isExitedRunStatus(sourceRun.status) ||
      !sourceRun.sandboxServerUrl
    ) {
      return;
    }

    const claimed = await db
      .update(taskRuns)
      .set({
        result: sql`coalesce(${taskRuns.result}, '{}'::jsonb) || jsonb_build_object(${NOTIFIED_RESULT_KEY}::text, to_jsonb(now()))`,
      })
      .where(
        and(
          eq(taskRuns.id, run.id),
          sql`(${taskRuns.result} -> ${NOTIFIED_RESULT_KEY}) is null`,
        ),
      )
      .returning({ id: taskRuns.id });

    if (claimed.length === 0) {
      return;
    }

    const prompt = buildSettleNotificationPrompt({
      taskId: run.taskId,
      taskTitle:
        taskTitle ??
        (run as TaskRun & { task?: { title: string | null } }).task?.title ??
        null,
      status,
      environmentSetupState: run.environmentSetupState ?? null,
      error: run.error ?? null,
    });

    await withSandboxServerRpcClient({
      runId: sourceRun.id,
      userId: null,
      sandboxServerUrl: sourceRun.sandboxServerUrl,
      call: (client) =>
        client.commands.sendPrompt.mutate({
          prompt,
          source: 'task-settled',
          visibleInTranscript: false,
        }),
    });

    await recordTaskRunLifecycleEvent(db, {
      runId: run.id,
      taskId: run.taskId,
      eventType: 'decision',
      message: `Delivered settle notification (${status}) to launching run #${sourceRun.id}.`,
      details: {
        reason: 'source_run_settle_notification',
        sourceRunId: sourceRun.id,
        status,
      },
    });
  } catch (error) {
    console.error(
      `[notifySourceRunOnSettle] Failed to notify source run for run ${run.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    try {
      await recordTaskRunLifecycleEvent(db, {
        runId: run.id,
        taskId: run.taskId,
        eventType: 'decision',
        message: `Failed to deliver settle notification to launching run #${run.sourceRunId}.`,
        details: {
          reason: 'source_run_settle_notification_failed',
          sourceRunId: run.sourceRunId,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    } catch {
      // Best-effort observability only.
    }
  }
}
