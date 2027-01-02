import { setTimeout as delay } from 'node:timers/promises';

import type { sdk } from '@roomote/sdk/client';
import { resolveTaskModelIdAlias, type TaskPayload } from '@roomote/types';

type TaskRunsClient = typeof sdk.taskRuns;
type ModelFallbackSwitch = Omit<
  Parameters<TaskRunsClient['applyModelFallback']>[0],
  'runId' | 'taskId'
>;

interface PersistModelFallbackOptions {
  request: ModelFallbackSwitch;
  runId: number;
  taskId: string;
  taskRuns: Pick<TaskRunsClient, 'applyModelFallback' | 'findFirstById'>;
  logger: { warn: (message: string) => void };
  sleep?: (ms: number) => Promise<unknown>;
}

const RETRY_DELAYS_MS = [1_000, 3_000] as const;

function stillSelectsFailedModel(
  payload: TaskPayload,
  { role, fromModelId }: ModelFallbackSwitch,
): boolean {
  const selected =
    role === 'coding' || role === 'codeReview'
      ? payload.harnessModelOverrides?.['opencode-server']
      : payload.modelRoleOverrides?.[role]?.model;
  return (
    selected !== undefined &&
    resolveTaskModelIdAlias(selected.trim()) ===
      resolveTaskModelIdAlias(fromModelId.trim())
  );
}

export async function persistModelFallback({
  request,
  runId,
  taskId,
  taskRuns,
  logger,
  sleep = delay,
}: PersistModelFallbackOptions): Promise<{
  saved: boolean;
  payload: TaskPayload | null;
}> {
  let saved = false;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]!);
    try {
      if (!saved) {
        await taskRuns.applyModelFallback({
          runId,
          taskId,
          role: request.role,
          fromModelId: request.fromModelId,
          toModelId: request.toModelId,
          toReasoningEffort: request.toReasoningEffort,
          errorSummary: request.errorSummary,
          trigger: request.trigger,
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        });
        saved = true;
      }
      const payload = (await taskRuns.findFirstById(runId))?.payload;
      if (payload && typeof payload === 'object') {
        if (stillSelectsFailedModel(payload, request)) {
          logger.warn(
            `[runTask] The run still selects ${request.fromModelId} after the model fallback was saved.`,
          );
          return { saved: false, payload: null };
        }
        return { saved, payload };
      }
      throw new Error('The task run has no payload.');
    } catch (error) {
      logger.warn(
        `[runTask] Failed to ${saved ? 'reread the run after' : 'save'} the model fallback (attempt ${attempt + 1}/${RETRY_DELAYS_MS.length + 1}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { saved, payload: null };
}
