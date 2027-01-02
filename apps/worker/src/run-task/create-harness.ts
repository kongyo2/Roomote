import type { ResultPromise } from 'execa';

import { type DequeuedTaskRun, sdk } from '@roomote/sdk/client';
import {
  buildTaskModelRoleOverrideEnv,
  getHarnessModelOverride,
  isReasoningEffort,
  isPrReviewRun,
  formatTriedModelsText,
  readModelFallbackChain,
  resolveNextModelFallback,
  TASK_MODEL_ROLE_DESCRIPTORS,
  MODEL_FALLBACK_AGENT_ROLES,
  TaskEventName,
  ACP_ENVELOPE_EVENT_TYPES,
  asString,
  type EnvironmentMcpServers,
  type LaunchCodingHarness,
  type ModelFallbackEntry,
  type TaskModelRole,
} from '@roomote/types';

import { type Harness, startOpenCodeServerHarness } from '../sandbox-server';
import {
  type IntegrationMcpOptions,
  resolveBuiltInMcpServers,
} from '../commands/setup/setup-mcps';
import type { HarnessLogger } from '../logging';

import { captureWorkerException } from '../monitoring/sentry';

import type { RunTaskCallbacks, RunTaskContext } from './types';
import { buildHarnessCommandEnv } from './harnesses';
import { createDiagnosticEventRecorder } from './diagnostic-events';
import { ModelFallbackTracker } from './model-fallback-tracker';
import { ReconnectableHarness } from './reconnectable-harness';
import { subscribeHarnessCallbacks } from './subscribe-harness-callbacks';

const MAIN_FALLBACK_ROLES: readonly TaskModelRole[] = ['coding', 'codeReview'];
const SUBAGENT_FALLBACK_ROLES: readonly TaskModelRole[] = Object.values(
  MODEL_FALLBACK_AGENT_ROLES,
);

/** Prompts the worker sends itself to continue the request it is working on. */
function isContinuationPromptSource(source: string | undefined): boolean {
  return (
    source === 'model-fallback-recovery' ||
    source?.startsWith('opencode-') === true
  );
}

interface CreateHarnessOptions {
  harnessType: LaunchCodingHarness;
  workspacePath: string;
  runtimeEnv: Record<string, string>;
  harnessSessionId: string | undefined;
  cancelSignal: AbortSignal;
  integrations: IntegrationMcpOptions;
  mcpTaskEnv: Record<string, string>;
  environmentMcpServers?: EnvironmentMcpServers;
  /**
   * Deployment-scoped custom stdio MCP servers, fetched once at task start.
   * Merged after environment servers, so an environment entry with the same
   * name wins.
   */
  deploymentMcpServers?: EnvironmentMcpServers;
  /**
   * Operator-defined deployment env vars. Always eligible for ${...}
   * substitution in custom MCP config, regardless of variable name.
   */
  operatorEnvVars?: Record<string, string>;
  taskRun: DequeuedTaskRun['taskRun'];
  userAttentionNotificationsEnabled?: boolean;
  developerInstructionsContent?: string;
  callbacks: RunTaskCallbacks;
  context: RunTaskContext;
  logger: HarnessLogger;
  prepareQueuedPromptActorScope?: (
    targetUserId?: string,
    delivery?: {
      kind: 'queuedPrompt' | 'userInputAnswer';
      clientMessageId?: string;
    },
  ) => Promise<{
    shouldReconnect: boolean;
    shouldBlockPrompt?: boolean;
    shouldSkipPrompt?: boolean;
    reason?: string;
  }>;
}

interface CreateHarnessResult {
  harness: Harness;
  getSubprocess: () => ResultPromise | null;
  /** Unsubscribe from message/envelope event subscriptions. */
  unsubscribe: () => Promise<void>;
  /** Deliver the turn's closing assistant message before idle settlement. */
  flushPendingCompletionEvents: () => Promise<void>;
  /** Skip a fallback for the current request because it cannot be selected. */
  markFallbackTargetUnavailable: (role: TaskModelRole, modelId: string) => void;
}

export async function createHarness({
  harnessType,
  workspacePath,
  runtimeEnv,
  harnessSessionId,
  cancelSignal,
  integrations,
  mcpTaskEnv,
  environmentMcpServers,
  deploymentMcpServers,
  operatorEnvVars,
  taskRun,
  userAttentionNotificationsEnabled,
  developerInstructionsContent,
  callbacks,
  context,
  logger,
  prepareQueuedPromptActorScope,
}: CreateHarnessOptions): Promise<CreateHarnessResult> {
  const stampHarnessStarted = () => {
    // Best-effort: do not derail task startup on telemetry failures.
    void sdk.taskRuns
      .stampMilestone({
        runId: taskRun.id,
        field: 'harnessStartedAt',
      })
      .catch(() => {});
  };

  const diagnosticEvents = createDiagnosticEventRecorder({
    runId: taskRun.id,
    logger,
  });

  // Shared by every harness this task spawns. The chains are those of the
  // latest spawn.
  const fallbackTracker = new ModelFallbackTracker();
  const fallbackChains = new Map<TaskModelRole, ModelFallbackEntry[]>();
  let turnCompleted = false;

  const resolveNextFallback = (
    role: TaskModelRole,
    activeModelId: string,
  ): ModelFallbackEntry | null => {
    const next = fallbackTracker.next(
      role,
      fallbackChains.get(role) ?? [],
      activeModelId,
    );
    const triedModels = next
      ? ''
      : formatTriedModelsText(fallbackTracker.tried(role, activeModelId));
    // The provider reports every retry, so the same failure asks repeatedly.
    if (triedModels && fallbackTracker.markExhausted(role, activeModelId)) {
      logger.warn(
        `[createHarness] No fallback model is left for role=${role}. ${triedModels}`,
      );
    }
    return next;
  };

  const spawnHarness = async (options?: {
    initialSessionId?: string;
  }): Promise<{ harness: Harness; subprocess: ResultPromise }> => {
    const resolvedMcps = resolveBuiltInMcpServers(
      mcpTaskEnv,
      integrations,
      environmentMcpServers,
      operatorEnvVars,
      deploymentMcpServers,
    );
    const modelOverride = taskRun.payload?.harnessModelOverrides
      ? getHarnessModelOverride(
          taskRun.payload.harnessModelOverrides,
          harnessType,
        )
      : undefined;
    // Per-task reasoning effort stamped at launch (or set explicitly via the
    // public API). Applied to the effective coding model, which per-role env
    // levels do not cover when a launch-time model override is in play.
    const reasoningEffortOverride = isReasoningEffort(
      taskRun.payload?.reasoningEffort,
    )
      ? taskRun.payload.reasoningEffort
      : undefined;
    // Read at every spawn (not just the first) so a config-update restart
    // regenerates the OpenCode config from the task's current overrides.
    const modelRoleOverrideEnv = buildTaskModelRoleOverrideEnv(
      taskRun.payload?.modelRoleOverrides,
    );
    // Rebuilt at every spawn so a restart picks up guards added to the
    // runtime env after startup, such as on-demand checkout tool config.
    const harnessCommandEnv = buildHarnessCommandEnv(runtimeEnv);
    const spawnRuntimeEnv =
      Object.keys(modelRoleOverrideEnv).length > 0
        ? { ...harnessCommandEnv, ...modelRoleOverrideEnv }
        : harnessCommandEnv;
    const fallbackRole = isPrReviewRun(taskRun)
      ? ('codeReview' as const)
      : ('coding' as const);
    for (const role of [fallbackRole, ...SUBAGENT_FALLBACK_ROLES]) {
      fallbackChains.set(role, readModelFallbackChain(spawnRuntimeEnv, role));
    }
    // Subagent roles left at "Same as coding" have no role model env var; the
    // generated OpenCode agents then run on the effective coding model.
    const effectiveCodingModel =
      modelOverride ??
      spawnRuntimeEnv[TASK_MODEL_ROLE_DESCRIPTORS.coding.modelEnvVar];
    const agentFallbacks = Object.fromEntries(
      Object.entries(MODEL_FALLBACK_AGENT_ROLES).flatMap(
        ([agentType, role]) => {
          const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
          const activeModelId =
            spawnRuntimeEnv[descriptor.modelEnvVar] ??
            (descriptor.modelFallback === 'coding'
              ? effectiveCodingModel
              : undefined);
          if (!activeModelId) return [];
          // A role stays registered while its request used a fallback, so that
          // the last failure can still be attributed to the whole list.
          const canFallBack =
            resolveNextModelFallback(
              fallbackChains.get(role) ?? [],
              activeModelId,
              [],
            ) !== null || fallbackTracker.tried(role, activeModelId).length > 1;
          return canFallBack ? [[agentType, { role, activeModelId }]] : [];
        },
      ),
    );

    const commonOptions = {
      workspacePath,
      runtimeEnv: spawnRuntimeEnv,
      cancelSignal,
      logger,
      mcpServers: resolvedMcps,
      initialSessionId: options?.initialSessionId ?? harnessSessionId,
      beforeQueuedPrompt: prepareQueuedPromptActorScope
        ? async ({
            userId,
            clientMessageId,
            kind,
          }: {
            userId?: string;
            clientMessageId?: string;
            kind: 'queuedPrompt' | 'userInputAnswer';
          }) =>
            await prepareQueuedPromptActorScope(userId, {
              kind,
              clientMessageId,
            })
        : undefined,
      ...(modelOverride ? { modelOverride } : {}),
      ...(reasoningEffortOverride ? { reasoningEffortOverride } : {}),
      ...(fallbackChains.get(fallbackRole)?.length
        ? {
            fallbackRole,
            activeModelId:
              modelOverride ??
              spawnRuntimeEnv[
                TASK_MODEL_ROLE_DESCRIPTORS[fallbackRole].modelEnvVar
              ],
          }
        : {}),
      resolveNextFallback,
      getTriedModels: (role: TaskModelRole, activeModelId: string) =>
        fallbackTracker.tried(role, activeModelId),
      ...(Object.keys(agentFallbacks).length > 0 ? { agentFallbacks } : {}),
    };

    const spawned = await startOpenCodeServerHarness({
      ...commonOptions,
      developerInstructionsContent,
      onDiagnostic: (input) => {
        diagnosticEvents.record(input);
      },
      onUnexpectedExit: (certificate) => {
        const summary = `OpenCode server exited unexpectedly (code=${
          certificate.exitCode ?? 'none'
        }, signal=${certificate.signal ?? 'none'}) after ${Math.round(
          certificate.uptimeMs / 1000,
        )}s`;

        diagnosticEvents.record({
          kind: 'opencode_unexpected_exit',
          message: summary,
          details: {
            exitCode: certificate.exitCode,
            signal: certificate.signal,
            uptimeMs: certificate.uptimeMs,
            memoryAfterExit: certificate.memoryAfterExit,
            outputTail: certificate.outputTail,
          },
        });
        captureWorkerException(new Error(summary), {
          runId: taskRun.id,
          taskId: taskRun.taskId ?? undefined,
          component: 'createHarness',
          stage: 'opencode_unexpected_exit',
          exitCode: certificate.exitCode,
          signal: certificate.signal,
          uptimeMs: certificate.uptimeMs,
        });
      },
    });
    fallbackTracker.endSwitch();
    return spawned;
  };

  const reconnectableHarness = new ReconnectableHarness({
    logger,
    spawnHarness,
    diagnosticEvents,
  });
  reconnectableHarness.on('modelFallbackRequested', (request) => {
    fallbackTracker.markFailed(request.role, request.fromModelId);
    fallbackTracker.beginSwitch();
  });
  reconnectableHarness.on('taskEvent', (event) => {
    if (event.eventName === TaskEventName.TaskAborted) {
      fallbackTracker.reset();
    } else if (event.eventName === TaskEventName.TaskCompleted) {
      fallbackTracker.reset(MAIN_FALLBACK_ROLES);
      turnCompleted = true;
    }
  });
  reconnectableHarness.on('runtimePersistedEnvelope', (envelope) => {
    // A background delegation can fail after its turn and wake the agent
    // without a prompt. Subagent failures therefore last until the next
    // request: otherwise every re-delegation would start the list over.
    if (
      turnCompleted &&
      envelope.eventType === ACP_ENVELOPE_EVENT_TYPES.UserPrompt &&
      !isContinuationPromptSource(asString(envelope.metadata?.source))
    ) {
      turnCompleted = false;
      fallbackTracker.reset(SUBAGENT_FALLBACK_ROLES);
    }
  });
  await reconnectableHarness.start({ initialSessionId: harnessSessionId });
  stampHarnessStarted();

  const unsubscribe = subscribeHarnessCallbacks({
    harness: reconnectableHarness,
    taskRun,
    userAttentionNotificationsEnabled,
    callbacks,
    context,
    logger,
    mcpTaskEnv,
  });

  return {
    harness: reconnectableHarness,
    getSubprocess: () => reconnectableHarness.getCurrentSubprocess(),
    unsubscribe,
    flushPendingCompletionEvents: unsubscribe.flushPendingCompletionEvents,
    markFallbackTargetUnavailable: (role, modelId) =>
      fallbackTracker.markUnavailable(role, modelId),
  };
}
