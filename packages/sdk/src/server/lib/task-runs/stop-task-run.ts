import { TRPCClientError } from '@trpc/client';
import { withSandboxServerRpcClient } from '../auth/sandbox-server-rpc';
import {
  and,
  cancelTaskRunDirect,
  db,
  eq,
  isNull,
  taskRuns,
} from '@roomote/db/server';
import { type RunStatus, isExitedRunStatus } from '@roomote/types';
import { captureTaskSettled } from '@roomote/telemetry/server';

interface StopTaskRun {
  id: number;
  status: RunStatus;
  sandboxServerUrl: string | null;
  actingUserId: string | null;
}

interface StopTaskAttribution {
  name?: string;
  source?: string;
}

type StopTaskRunResult =
  | { success: true; mode: 'sandbox_stop' | 'direct_cancel' }
  | { success: false; error: string; statusCode: 404 | 409 | 502 };

type StopTaskRunResolution =
  | { kind: 'not_found' }
  | { kind: 'terminal'; status: RunStatus }
  | { kind: 'no_sandbox' }
  | { kind: 'sandbox'; run: StopTaskRun & { sandboxServerUrl: string } };

async function findCurrentStopTaskRun(
  runId: number,
): Promise<StopTaskRun | null> {
  return (
    (await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, runId),
      columns: {
        id: true,
        status: true,
        sandboxServerUrl: true,
        actingUserId: true,
      },
    })) ?? null
  );
}

async function markCancelRequested(runId: number): Promise<void> {
  await db
    .update(taskRuns)
    .set({ cancelRequestedAt: new Date() })
    .where(and(eq(taskRuns.id, runId), isNull(taskRuns.cancelRequestedAt)));
}

async function cancelTaskRunBeforeSandbox(runId: number): Promise<boolean> {
  const canceled = await cancelTaskRunDirect({ runId });
  if (canceled) {
    void captureTaskSettled(runId, 'canceled');
  }
  return canceled;
}

function createTaskNotFoundResult(): StopTaskRunResult {
  return {
    success: false,
    statusCode: 404,
    error: 'Task not found',
  };
}

function createTaskNotActiveResult(status: RunStatus): StopTaskRunResult {
  return {
    success: false,
    statusCode: 409,
    error: `Task is not active (status: ${status})`,
  };
}

function createNoSandboxResult(): StopTaskRunResult {
  return {
    success: false,
    statusCode: 409,
    error: 'Task has no active sandbox. The worker may still be booting.',
  };
}

function resolveStopTaskRun(run: StopTaskRun | null): StopTaskRunResolution {
  if (!run) {
    return { kind: 'not_found' };
  }

  if (isExitedRunStatus(run.status)) {
    return { kind: 'terminal', status: run.status };
  }

  if (!run.sandboxServerUrl) {
    return { kind: 'no_sandbox' };
  }

  return {
    kind: 'sandbox',
    run: {
      ...run,
      sandboxServerUrl: run.sandboxServerUrl,
    },
  };
}

function stopTaskResolutionToResult(
  resolution: Exclude<StopTaskRunResolution, { kind: 'sandbox' }>,
): StopTaskRunResult {
  switch (resolution.kind) {
    case 'not_found':
      return createTaskNotFoundResult();
    case 'terminal':
      return createTaskNotActiveResult(resolution.status);
    case 'no_sandbox':
      return createNoSandboxResult();
  }
}

async function readCurrentStopTaskResolution(
  runId: number,
): Promise<StopTaskRunResolution> {
  return resolveStopTaskRun(await findCurrentStopTaskRun(runId));
}

async function stopTaskSandboxRun(params: {
  run: StopTaskRun & { sandboxServerUrl: string };
  authUserId?: string | null;
  cancelledBy?: StopTaskAttribution;
  terminate?: boolean;
}): Promise<StopTaskRunResult> {
  const { run, authUserId, cancelledBy, terminate } = params;
  const tokenUserId = authUserId ?? run.actingUserId ?? null;

  if (terminate) {
    await markCancelRequested(run.id);
  }

  try {
    await withSandboxServerRpcClient({
      runId: run.id,
      userId: tokenUserId,
      sandboxServerUrl: run.sandboxServerUrl,
      call: (client) =>
        client.commands.cancelTask.mutate({
          ...(cancelledBy ? { cancelledBy } : {}),
          ...(terminate ? { terminate: true } : {}),
        }),
    });

    return { success: true, mode: 'sandbox_stop' };
  } catch (error) {
    if (error instanceof TRPCClientError) {
      return {
        success: false,
        statusCode: 502,
        error: `Sandbox error: ${error.message}`,
      };
    }

    throw error;
  }
}

export async function stopTaskRun(params: {
  run: StopTaskRun;
  authUserId?: string | null;
  allowDirectCancelWithoutSandbox?: boolean;
  cancelledBy?: StopTaskAttribution;
  terminate?: boolean;
}): Promise<StopTaskRunResult> {
  const {
    run,
    authUserId,
    allowDirectCancelWithoutSandbox,
    cancelledBy,
    terminate,
  } = params;

  const initialResolution = resolveStopTaskRun(run);

  if (initialResolution.kind === 'terminal') {
    return createTaskNotActiveResult(initialResolution.status);
  }

  if (initialResolution.kind === 'sandbox') {
    return await stopTaskSandboxRun({
      run: initialResolution.run,
      authUserId,
      cancelledBy,
      terminate,
    });
  }

  const refreshedResolution = await readCurrentStopTaskResolution(run.id);

  if (refreshedResolution.kind === 'sandbox') {
    return await stopTaskSandboxRun({
      run: refreshedResolution.run,
      authUserId,
      cancelledBy,
      terminate,
    });
  }

  if (!allowDirectCancelWithoutSandbox) {
    return stopTaskResolutionToResult(refreshedResolution);
  }

  if (refreshedResolution.kind !== 'no_sandbox') {
    return stopTaskResolutionToResult(refreshedResolution);
  }

  if (await cancelTaskRunBeforeSandbox(run.id)) {
    return { success: true, mode: 'direct_cancel' };
  }

  const racedResolution = await readCurrentStopTaskResolution(run.id);

  if (racedResolution.kind === 'sandbox') {
    return await stopTaskSandboxRun({
      run: racedResolution.run,
      authUserId,
      cancelledBy,
      terminate,
    });
  }

  return stopTaskResolutionToResult(racedResolution);
}
