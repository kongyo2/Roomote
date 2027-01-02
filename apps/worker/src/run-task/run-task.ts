import { resolveWorkerReleaseMetadata } from '../monitoring/worker-release-metadata';
import {
  type CommunicationProvider,
  type AcpRequestUserInputAnswers,
  buildInferenceGatewayUrl,
  buildInferenceProviderRecoveryPrompt,
  DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES,
  INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME,
  INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME,
  INFERENCE_GATEWAY_XAI_ENV_VAR_NAME,
  INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME,
  INFERENCE_GATEWAY_URL_ENV_VAR_NAME,
  OPENCODE_AUTH_CONTENT_ENV_VAR_NAME,
  parseInferenceGatewayKeys,
  RunStatus,
  TaskPayloadKind,
  type QueuedCommunicationMessage,
  getSlackChannelFromTaskPayload,
  getSlackThreadTsFromTaskPayload,
  getFastAgentParentFromPayload,
  getTaskReportConsumerFromPayload,
  isCommunicationProvider,
  SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
  SANDBOX_SERVER_PORT,
  SANDBOX_TIMEOUT_MS,
  scrubDisabledModelsFromRoleEnv,
  TASK_MODEL_ROLE_DESCRIPTORS,
  TASK_MODEL_ROLES,
} from '@roomote/types';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import packageJson from '../../../../package.json';

import { validateToken } from '@roomote/auth/client';
import {
  buildRoomoteSystemPrompt,
  FAST_ONLY_PACKAGED_SKILL_INVOCATIONS,
  resolveRoomoteReleaseVersion,
  stripLeadingSlackProductMention,
  wrapSlackMessage,
} from '@roomote/cloud-agents';
import { instanceSkills, sdk } from '@roomote/sdk/client';
import {
  prependLinearMessages,
  type LinearSessionMessage,
} from '@roomote/linear/client';
import { prependSlackMessages } from '@roomote/slack/client';
import { prependCommunicationMessages } from '@roomote/communication/messages';

import {
  HarnessManager,
  createInitialTaskState,
  createServer,
} from '../sandbox-server';
import {
  TaskCommandName,
  type HarnessEvents,
} from '../sandbox-server/lib/harness';
import { recordChatTurnStart } from '../mcp/roomote-mcp-server/chat-reply-satisfaction';
import { recordSandboxPromptSlackTurnStart } from '../sandbox-server/procedures/slackReplyTurnTracking';
import { type IntegrationMcpOptions } from '../commands/setup/setup-mcps';

import type {
  EnvironmentSetupSettledOutcome,
  RunTaskOptions,
  RunTaskState,
} from './types';
import {
  DEFAULT_DELEGATED_KEEPALIVE_MS,
  DEFAULT_KEEPALIVE_DEV_MS,
  DEFAULT_KEEPALIVE_MS,
} from './constants';
import { buildOpenCodeHarnessEnv, sanitizeEnv } from './env';
import { persistModelFallback } from './persist-model-fallback';
import { startPolling, stopPolling } from './polling';
import { getLinearSessionIdFromResumePayload } from './linear-resume-payload';
import { awaitSubprocess } from './subprocess';
import { resolveStatus } from './resolve-status';
import { getDefaultKeepaliveMs } from './completion';
import { waitForExternalSleepAction } from './wait-for-external-sleep-action';
import { scrubSandboxSecretsBeforeSnapshot } from '../commands/utils/scrub-sandbox-secrets';
import {
  buildWorkerRuntimeStateDetails,
  buildWorkerTaskEventDetails,
  createWorkerRuntimeEventRecorder,
} from './task-run-events';
import { TaskCancellationController } from './task-cancellation-controller';
import {
  activateSkillsFolder,
  resolvePackagedSkillsFolder,
  seedRuntimeHomeMiseGlobalConfig,
} from './agent-home';
import { installZeroCli } from '../commands/setup/agent-clis';
import { buildJevgrepTerminalEnv, setupJevgrep } from './jevgrep';
import { buildJudgementTerminalEnv, setupJudgement } from './judgement-proxy';

import { createHarness } from './create-harness';
import { createActorScopedMcpRefresher } from './actor-scoped-mcp-refresh';
import { createActorMismatchSkipNotifier } from './actor-mismatch-notice';
import { buildSandboxInstruction } from './sandbox-instruction';
import {
  buildMcpTaskEnv,
  getCommunicationReplyContext,
  getSlackReplyContext,
  getFastAgentChildRuntimeEnv,
} from './mcp-task-env';
import {
  type ActorMismatchPolicy,
  prepareActorScopedTurn as prepareActorScopedTurnHelper,
  syncActorScopedTurnState,
} from './prepare-actor-scoped-turn';
import {
  getRepoLocalSkillInvocations,
  type RepoLocalSkill,
} from '../workspace/repo-local-skills';
import { resolveWorkerCodingHarness } from '../lib/resolve-worker-coding-harness';
import { writeSharedWorkspaceAgentsFile } from './shared-workspace-agents';
import { ON_DEMAND_REPOSITORIES_ENV_VAR } from '../workspace/on-demand-repositories';
import {
  getFollowUpWorkflowPhase,
  getInitialWorkflowPhase,
} from './workflow-phase';
import { wrapCommunicationMessage } from './communication-message-prompt';
import { settleMissingChatCloseoutFallback } from './missing-chat-closeout-fallback-settlement';
import { isMissingSlackReplyTargetProcedureError } from './slack-reply-target';
import { installRepositoryJudgement } from './repository-judgement';

function formatEnvironmentInstructions(
  instructions?: string,
): string | undefined {
  if (!instructions) {
    return undefined;
  }

  return `<environment-instructions>\n${instructions}\n</environment-instructions>`;
}

function normalizeInstructionText(instructions?: string): string | undefined {
  const trimmed = instructions?.trim();

  return trimmed ? trimmed : undefined;
}

function resolveTaskRuntimeHomeDir(workspacePath: string): string {
  return join(workspacePath, '.roomote-runtime-home');
}

function formatWorkspaceReadinessWarnings(
  warnings?: string[],
): string | undefined {
  const normalizedWarnings =
    warnings?.map((warning) => warning.trim()).filter(Boolean) ?? [];

  if (normalizedWarnings.length === 0) {
    return undefined;
  }

  return [
    'Workspace readiness notice:',
    'This task is starting before workspace readiness is fully settled. Some environment setup steps may still be running or may have reported warnings.',
    'Acknowledge this politely if it affects the user request, and do not assume the environment is fully configured.',
    ...normalizedWarnings.map((warning) => `- ${warning}`),
  ].join('\n');
}

function buildEnvironmentSetupSettledPrompt(
  outcome: EnvironmentSetupSettledOutcome,
): string {
  const doNotRepeatQuestions =
    'If you have already asked the user a question that is still unanswered, do not repeat or re-issue it — keep waiting for their reply.';

  if (outcome.status === 'rejected') {
    return [
      ...buildEnvironmentSetupSettledOutcomeSummary(outcome),
      'Check `.roomote/setup-status.json` and `.roomote/setup-logs/` in the workspace root before relying on installed dependencies or running services. Continue with the user request and mention the failure if it affects your work.',
      doNotRepeatQuestions,
    ].join('\n');
  }

  if (outcome.warningMessages.length > 0) {
    return [
      ...buildEnvironmentSetupSettledOutcomeSummary(outcome),
      'Details are in `.roomote/setup-status.json` and `.roomote/setup-logs/` in the workspace root. Verify anything you depend on is actually available. Continue with the user request; only mention this if it affects your work.',
      doNotRepeatQuestions,
    ].join('\n');
  }

  return [
    ...buildEnvironmentSetupSettledOutcomeSummary(outcome),
    'The environment is now fully configured; `.roomote/setup-status.json` has per-command results. Continue with the user request — no action or acknowledgement is needed.',
    doNotRepeatQuestions,
  ].join('\n');
}

function buildEnvironmentSetupSettledOutcomeSummary(
  outcome: EnvironmentSetupSettledOutcome,
): string[] {
  if (outcome.status === 'rejected') {
    return [
      'Environment setup update: background environment setup failed unexpectedly.',
      `Error: ${outcome.errorMessage}`,
    ];
  }

  if (outcome.warningMessages.length > 0) {
    return [
      'Environment setup update: background environment setup (repository setup commands and Docker projects) finished with warnings:',
      ...outcome.warningMessages.map((warning) => `- ${warning}`),
    ];
  }

  return [
    'Environment setup update: background environment setup (repository setup commands and Docker projects) finished successfully.',
  ];
}

function buildEnvironmentSetupSettledWakePrompt(
  outcome: EnvironmentSetupSettledOutcome,
): string {
  return [
    ...buildEnvironmentSetupSettledOutcomeSummary(outcome),
    'Per-command results are in `.roomote/setup-status.json` in the workspace root, with output logs under `.roomote/setup-logs/`.',
    'Your previous turn ended while this environment setup was still running.',
    "If any part of the user's request was deferred or reported as blocked because setup had not finished, continue that work now and report the outcome as you normally would.",
    'If the request was already fully handled, end this turn immediately without calling any tools and without posting any message — this update needs no acknowledgement.',
  ].join('\n');
}

function getInitialSlackTurnMessageTs(taskRun: {
  payloadKind: string;
  payload: unknown;
}): string | null {
  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return null;
  }

  const payload = taskRun.payload as {
    slackOriginMessageTs?: unknown;
    thread_ts?: unknown;
    ts?: unknown;
    communicationProvider?: unknown;
    communicationMessageId?: unknown;
  };

  if (
    (payload.communicationProvider === 'telegram' ||
      payload.communicationProvider === 'teams' ||
      payload.communicationProvider === 'discord') &&
    typeof payload.communicationMessageId === 'string' &&
    payload.communicationMessageId.trim()
  ) {
    return payload.communicationMessageId.trim();
  }

  if (
    taskRun.payloadKind !== TaskPayloadKind.SlackAppMention &&
    taskRun.payloadKind !== TaskPayloadKind.SnapshotResume
  ) {
    return null;
  }

  for (const value of [
    payload.slackOriginMessageTs,
    payload.ts,
    payload.thread_ts,
  ]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return null;
}

function isCommunicationLaunchPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const provider = (payload as { communicationProvider?: unknown })
    .communicationProvider;

  return (
    provider === 'telegram' || provider === 'teams' || provider === 'discord'
  );
}

function shouldAllowEmojiReactionOnInitialTurn(taskRun: {
  payloadKind: string;
  payload: unknown;
}): boolean {
  if (taskRun.payloadKind === TaskPayloadKind.SlackAppMention) {
    return false;
  }

  return !isCommunicationLaunchPayload(taskRun.payload);
}

function hasAutomationWorkItemId(taskRun: { payload: unknown }): boolean {
  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return false;
  }

  const payload = taskRun.payload as {
    automationWorkItemId?: unknown;
  };

  return (
    typeof payload.automationWorkItemId === 'string' &&
    payload.automationWorkItemId.trim().length > 0
  );
}

function hasCustomAutomationId(taskRun: { payload: unknown }): boolean {
  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return false;
  }

  const payload = taskRun.payload as {
    customAutomationId?: unknown;
  };

  return (
    typeof payload.customAutomationId === 'string' &&
    payload.customAutomationId.trim().length > 0
  );
}

function hasScheduledAutomationSource(taskRun: { payload: unknown }): boolean {
  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return false;
  }

  const payload = taskRun.payload as {
    suggestionSource?: unknown;
  };

  return (
    typeof payload.suggestionSource === 'string' &&
    payload.suggestionSource.trim().length > 0
  );
}

function getReplySatisfactionPolicyState(taskRun: { payload: unknown }): {
  suppressNonTerminalRepliesWithoutTurn?: true;
  requiresTerminalCloseoutWithoutTurn?: true;
} {
  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return {};
  }

  const payload = taskRun.payload as {
    suppressNonTerminalRepliesWithoutTurn?: unknown;
    requiresTerminalCloseoutWithoutTurn?: unknown;
  };

  return {
    ...(payload.suppressNonTerminalRepliesWithoutTurn === true
      ? { suppressNonTerminalRepliesWithoutTurn: true }
      : {}),
    ...(payload.requiresTerminalCloseoutWithoutTurn === true
      ? { requiresTerminalCloseoutWithoutTurn: true }
      : {}),
  };
}

function isSilentChannelAutomationLaunch(taskRun: {
  payload: unknown;
}): boolean {
  return (
    hasAutomationWorkItemId(taskRun) ||
    hasCustomAutomationId(taskRun) ||
    hasScheduledAutomationSource(taskRun)
  );
}

function shouldRequireInitialAckOnInitialTurn(taskRun: {
  payloadKind: string;
  payload: unknown;
}): boolean {
  if (isSilentChannelAutomationLaunch(taskRun)) {
    return false;
  }

  if (taskRun.payloadKind === TaskPayloadKind.SlackAppMention) {
    return false;
  }

  return true;
}

function unwrapRequestTag(prompt: string): string | undefined {
  const trimmed = prompt.trim();

  if (!trimmed.startsWith('<request>') || !trimmed.endsWith('</request>')) {
    return undefined;
  }

  return trimmed
    .slice('<request>'.length, trimmed.length - '</request>'.length)
    .trim();
}

function promoteExplicitRepoLocalSkillInvocation({
  prompt,
  repoLocalSkills,
}: {
  prompt: string;
  repoLocalSkills?: RepoLocalSkill[];
}): string {
  if (!repoLocalSkills?.length) {
    return prompt;
  }

  const requestBody = unwrapRequestTag(prompt);

  if (!requestBody) {
    return prompt;
  }

  const [commandLineRaw, ...remainingLines] = requestBody.split('\n');
  const commandLine = commandLineRaw?.trim() ?? '';

  const repoLocalSkillNames = new Set(
    getRepoLocalSkillInvocations(repoLocalSkills).map(
      (skill) => skill.invocationName,
    ),
  );
  const prefixedSkillMatch = commandLine.match(/^[$/]([A-Za-z0-9._-]+)$/u);
  const plainSkillMatch = commandLine.match(/^([A-Za-z0-9._-]+)$/u);
  const explicitInvocation =
    prefixedSkillMatch?.[1] && repoLocalSkillNames.has(prefixedSkillMatch[1])
      ? commandLine
      : plainSkillMatch?.[1] && repoLocalSkillNames.has(plainSkillMatch[1])
        ? commandLine
        : undefined;

  if (!explicitInvocation) {
    return prompt;
  }

  const remainingBody = remainingLines.join('\n').trim();

  if (remainingBody.length === 0) {
    return explicitInvocation;
  }

  return `${explicitInvocation}\n<request>\n${remainingBody}\n</request>`;
}
function combineAgentInstructions({
  orgAgentInstructions,
  environmentAgentInstructions,
  workspaceReadinessWarnings,
  sandboxInstruction,
}: {
  orgAgentInstructions?: string;
  environmentAgentInstructions?: string;
  workspaceReadinessWarnings?: string[];
  sandboxInstruction?: string;
}): string | undefined {
  const normalizedOrgInstructions =
    normalizeInstructionText(orgAgentInstructions);
  const normalizedEnvironmentInstructions = normalizeInstructionText(
    environmentAgentInstructions,
  );
  const normalizedWorkspaceReadinessWarnings = normalizeInstructionText(
    formatWorkspaceReadinessWarnings(workspaceReadinessWarnings),
  );
  const normalizedSandboxInstruction =
    normalizeInstructionText(sandboxInstruction);

  let combinedInstructions: string | undefined;

  if (normalizedOrgInstructions && normalizedEnvironmentInstructions) {
    combinedInstructions = [
      'Organization-wide agent behavior:',
      normalizedOrgInstructions,
      '',
      'Environment-specific agent instructions:',
      normalizedEnvironmentInstructions,
    ].join('\n');
  } else {
    combinedInstructions =
      normalizedEnvironmentInstructions ?? normalizedOrgInstructions;
  }

  if (normalizedWorkspaceReadinessWarnings) {
    combinedInstructions = combinedInstructions
      ? `${combinedInstructions}\n\n${normalizedWorkspaceReadinessWarnings}`
      : normalizedWorkspaceReadinessWarnings;
  }

  if (normalizedSandboxInstruction) {
    combinedInstructions = combinedInstructions
      ? `${combinedInstructions}\n${normalizedSandboxInstruction}`
      : normalizedSandboxInstruction;
  }

  return combinedInstructions;
}

interface WorkerCrashContext {
  runId: number;
  logger: { error: (message: string) => void };
  getResult: () => unknown;
}

let activeWorkerCrashContext: WorkerCrashContext | null = null;
let workerCrashHandlersRegistered = false;

function handleWorkerCrash(kind: string, reason: unknown): void {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  const context = activeWorkerCrashContext;

  if (!context) {
    console.error(
      `[runTask] FATAL ${kind} outside an active task run: ${error.stack ?? error.message}`,
    );
    process.exit(1);
    return;
  }

  context.logger.error(
    `[runTask] FATAL ${kind}: ${error.stack ?? error.message}`,
  );
  setTimeout(() => process.exit(1), 5_000).unref();

  const result = context.getResult();
  const existingResult =
    result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : {};

  void sdk.taskRuns
    .update({
      id: context.runId,
      result: {
        ...existingResult,
        workerCrash: {
          kind,
          message: error.message,
          stack: error.stack?.slice(0, 4_000),
          atMs: Date.now(),
        },
      },
    })
    .catch(() => {})
    .finally(() => process.exit(1));
}

function ensureWorkerCrashHandlersRegistered(): void {
  if (workerCrashHandlersRegistered) {
    return;
  }

  workerCrashHandlersRegistered = true;
  process.on('uncaughtException', (error) =>
    handleWorkerCrash('uncaughtException', error),
  );
  process.on('unhandledRejection', (reason) =>
    handleWorkerCrash('unhandledRejection', reason),
  );
}

const DEFERRED_RESUME_PROMPT_RETRY_MS = 5_000;

type QueuedSnapshotResumeSlackMessage = {
  text: string;
  user: string;
  userId?: string;
  ts: string;
  images?: string[];
  formattedPrompt?: string;
  turnPolicy?: {
    reactionsAllowed?: boolean;
  };
};

type QueuedSnapshotResumeCommunicationMessage = QueuedCommunicationMessage & {
  provider: CommunicationProvider;
};

function getQueuedSnapshotResumeCommunicationMessages(
  payload: Record<string, unknown> | null,
): QueuedSnapshotResumeCommunicationMessage[] {
  return Array.isArray(payload?.queuedCommunicationMessages)
    ? (payload.queuedCommunicationMessages.filter(
        (message): message is QueuedSnapshotResumeCommunicationMessage =>
          Boolean(message) &&
          typeof message === 'object' &&
          isCommunicationProvider(
            (message as QueuedSnapshotResumeCommunicationMessage).provider,
          ) &&
          typeof (message as QueuedSnapshotResumeCommunicationMessage).text ===
            'string' &&
          typeof (message as QueuedSnapshotResumeCommunicationMessage).user ===
            'string' &&
          typeof (message as QueuedSnapshotResumeCommunicationMessage).ts ===
            'string',
      ) as QueuedSnapshotResumeCommunicationMessage[])
    : [];
}

function getQueuedSnapshotResumeSlackMessages(
  payload: Record<string, unknown> | null,
): QueuedSnapshotResumeSlackMessage[] {
  return Array.isArray(payload?.queuedSlackMessages)
    ? (payload.queuedSlackMessages.filter(
        (message): message is QueuedSnapshotResumeSlackMessage =>
          Boolean(message) &&
          typeof message === 'object' &&
          typeof (message as QueuedSnapshotResumeSlackMessage).text ===
            'string' &&
          typeof (message as QueuedSnapshotResumeSlackMessage).user ===
            'string' &&
          typeof (message as QueuedSnapshotResumeSlackMessage).ts === 'string',
      ) as QueuedSnapshotResumeSlackMessage[])
    : [];
}

function getQueuedSnapshotResumeLinearMessages(
  payload: Record<string, unknown> | null,
): LinearSessionMessage[] {
  return Array.isArray(payload?.queuedLinearMessages)
    ? (payload.queuedLinearMessages.filter(
        (message): message is LinearSessionMessage =>
          Boolean(message) &&
          typeof message === 'object' &&
          typeof (message as LinearSessionMessage).sessionId === 'string' &&
          typeof (message as LinearSessionMessage).organizationId ===
            'string' &&
          typeof (message as LinearSessionMessage).payload === 'object',
      ) as LinearSessionMessage[])
    : [];
}

export const runTask = async ({
  taskRun,
  sourceControlToken,
  envVars,
  userEnvVars,
  workspacePath,
  usesSharedWorkspaceRoot,
  repoPaths,
  repoLocalSkills,
  onDemandRepositories,
  workspaceReadinessWarnings,
  backgroundEnvironmentSetup,
  prompt,
  harnessInstructions,
  requestedWorkKind,
  task,
  orgAgentInstructions,
  agentInstructions,
  environmentConfig,
  callbacks,
  context,
  logger,
  cancelSignal: externalCancelSignal,
  harnessSessionId,
  workerEnv,
  skipExternalSleepAction = false,
  keepaliveMsOverride,
}: RunTaskOptions) => {
  const userAttentionNotificationsEnabled = Boolean(
    task?.surface === 'web' &&
    task.initiatorUserId &&
    !getFastAgentParentFromPayload(taskRun.payload),
  );

  await sdk.taskRuns.update({
    id: taskRun.id,
    status: RunStatus.Spawning,
  });
  await callbacks.onStatus?.(taskRun, RunStatus.Spawning, context);

  ensureWorkerCrashHandlersRegistered();
  activeWorkerCrashContext = {
    runId: taskRun.id,
    logger,
    getResult: () => taskRun.result,
  };
  let closeJudgementProxy: (() => Promise<void>) | undefined;
  let closeJevgrepProxy: (() => Promise<void>) | undefined;

  try {
    const harnessType = resolveWorkerCodingHarness(taskRun.harness);

    const pollingState: RunTaskState = {
      ...createInitialTaskState(),
      cancelInterval: undefined,
      slackMessageInterval: undefined,
      slackMessageCleanup: undefined,
      communicationMessageIntervals: undefined,
      communicationMessageCleanups: undefined,
      linearMessageInterval: undefined,
      githubTokenRefreshInterval: undefined,
    };

    const taskEnvVars = Object.fromEntries(
      Object.entries(envVars).filter(
        ([name]) => name !== SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
      ),
    );
    const unsanitizedEnv = workerEnv
      ? {
          ...workerEnv.buildUserFacingEnv(),
          ...(workerEnv.buildOpenCodeHarnessEnv?.() ?? {}),
          ...taskEnvVars,
        }
      : { ...process.env, ...taskEnvVars };
    delete unsanitizedEnv[SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME];
    for (const role of TASK_MODEL_ROLES) {
      const { fallbackModelEnvVar, fallbackChainEnvVar } =
        TASK_MODEL_ROLE_DESCRIPTORS[role];
      if (
        taskEnvVars[fallbackModelEnvVar]?.trim() &&
        !taskEnvVars[fallbackChainEnvVar]?.trim()
      ) {
        delete unsanitizedEnv[fallbackChainEnvVar];
      }
    }

    const sanitizedEnv = sanitizeEnv(unsanitizedEnv);
    const openCodeHarnessEnv = buildOpenCodeHarnessEnv(unsanitizedEnv);

    const deploymentEnvVars: Record<string, string> = Object.fromEntries(
      Object.entries(taskEnvVars).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );

    const runtimeEnv: Record<string, string> = {
      ...deploymentEnvVars,
      ...sanitizedEnv,
      ...openCodeHarnessEnv,
      R_APP_URL: workerEnv.roomoteAppUrl,
      ROOMOTE_PLATFORM_API_URL: workerEnv.trpcUrl,
      ROOMOTE_WORKSPACE_PATH: workspacePath,
      ROOMOTE_CLOUD_TOKEN: workerEnv.authToken,
      ROOMOTE_TASK_ID: taskRun.taskId,
      ROOMOTE_TASK_RUN_ID: String(taskRun.id),
      AGENT_BROWSER_SESSION: taskRun.taskId,
      ROOMOTE_TASK_TYPE: taskRun.payloadKind,
      ROOMOTE_AUTOMATION_TASK:
        taskRun.payloadKind === TaskPayloadKind.Scan ||
        isSilentChannelAutomationLaunch(taskRun)
          ? 'true'
          : 'false',
      ...(onDemandRepositories
        ? { [ON_DEMAND_REPOSITORIES_ENV_VAR]: 'true' }
        : {}),
      ...(unsanitizedEnv.ROOMOTE_AUTH_BYPASS_VALUE && {
        ROOMOTE_AUTH_BYPASS_VALUE: unsanitizedEnv.ROOMOTE_AUTH_BYPASS_VALUE,
      }),
      ...(unsanitizedEnv.ROOMOTE_AUTH_BYPASS_HEADER_NAME && {
        ROOMOTE_AUTH_BYPASS_HEADER_NAME:
          unsanitizedEnv.ROOMOTE_AUTH_BYPASS_HEADER_NAME,
      }),
    };
    for (const envVarName of DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES) {
      delete runtimeEnv[envVarName];
    }
    scrubDisabledModelsFromRoleEnv(runtimeEnv);

    const inferenceGatewayServedKeys = parseInferenceGatewayKeys(
      unsanitizedEnv[INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME],
    );
    const inferenceGatewayChatGpt =
      unsanitizedEnv[INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME] === '1';
    const inferenceGatewayGitHubCopilot =
      unsanitizedEnv[INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME] === '1';
    const inferenceGatewayXai =
      unsanitizedEnv[INFERENCE_GATEWAY_XAI_ENV_VAR_NAME] === '1';

    delete runtimeEnv[OPENCODE_AUTH_CONTENT_ENV_VAR_NAME];

    if (
      inferenceGatewayServedKeys.length > 0 ||
      inferenceGatewayChatGpt ||
      inferenceGatewayGitHubCopilot ||
      inferenceGatewayXai
    ) {
      for (const servedKey of inferenceGatewayServedKeys) {
        delete runtimeEnv[servedKey];
      }

      runtimeEnv[INFERENCE_GATEWAY_URL_ENV_VAR_NAME] = buildInferenceGatewayUrl(
        workerEnv.trpcUrl,
      );

      if (inferenceGatewayServedKeys.length > 0) {
        runtimeEnv[INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME] =
          inferenceGatewayServedKeys.join(',');
      } else {
        delete runtimeEnv[INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME];
      }

      if (inferenceGatewayChatGpt) {
        runtimeEnv[INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME] = '1';
      } else {
        delete runtimeEnv[INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME];
      }
      if (inferenceGatewayGitHubCopilot) {
        runtimeEnv[INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME] = '1';
      } else {
        delete runtimeEnv[INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME];
      }
      if (inferenceGatewayXai) {
        runtimeEnv[INFERENCE_GATEWAY_XAI_ENV_VAR_NAME] = '1';
      } else {
        delete runtimeEnv[INFERENCE_GATEWAY_XAI_ENV_VAR_NAME];
      }
    } else {
      delete runtimeEnv[INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME];
      delete runtimeEnv[INFERENCE_GATEWAY_URL_ENV_VAR_NAME];
      delete runtimeEnv[INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME];
      delete runtimeEnv[INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME];
      delete runtimeEnv[INFERENCE_GATEWAY_XAI_ENV_VAR_NAME];
    }

    if (workerEnv.credentialEgressBootstrapRequired) {
      Object.assign(runtimeEnv, workerEnv.buildCredentialEgressClientEnv());
      runtimeEnv.ROOMOTE_CREDENTIAL_EGRESS_API_PROXY = '1';
    }

    const workerHomeDir = runtimeEnv.HOME ?? sanitizedEnv.HOME ?? '';

    if (workerHomeDir) {
      runtimeEnv.HOME = resolveTaskRuntimeHomeDir(workspacePath);

      if (
        seedRuntimeHomeMiseGlobalConfig({
          homeDir: runtimeEnv.HOME,
          sourceHomeDir: workerHomeDir,
        })
      ) {
        logger.info(
          `[runTask] Seeded runtime home mise global config from ${workerHomeDir}`,
        );
      }
    }

    delete runtimeEnv.ROOMOTE_TASK_TERMINAL;
    delete runtimeEnv.ROOMOTE_SLACK_CHANNEL;
    delete runtimeEnv.ROOMOTE_SLACK_THREAD_TS;
    delete runtimeEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE;
    runtimeEnv.ROOMOTE_TASK_TERMINAL = 'true';

    const selectedSkillsFolder = resolvePackagedSkillsFolder({
      configuredSkillsFolder: undefined,
    });

    const initialPrompt = promoteExplicitRepoLocalSkillInvocation({
      prompt: prompt ?? '',
      repoLocalSkills,
    });
    const initialWorkflowPhase = getInitialWorkflowPhase({
      prompt: initialPrompt,
      requestedWorkKind: requestedWorkKind ?? null,
    });
    const hasInitialPrompt = initialPrompt.trim().length > 0;
    const images =
      'images' in taskRun.payload && taskRun.payload.images
        ? taskRun.payload.images
        : undefined;
    const hasInitialImages = Boolean(images?.length);

    const homeDir = runtimeEnv.HOME ?? sanitizedEnv.HOME ?? '';

    const judgementEnabled = await setupJudgement({
      runtimeEnv,
      homeDir,
      logger,
      registerCleanup: (close) => {
        closeJudgementProxy = close;
      },
    });

    const jevgrepEnabled = await setupJevgrep({
      runId: taskRun.id,
      homeDir,
      trpcUrl: workerEnv.trpcUrl,
      runtimeEnv,
      logger,
      registerCleanup: (close) => {
        closeJevgrepProxy = close;
      },
    });

    let zeroIntegrationEnabled = false;

    try {
      zeroIntegrationEnabled = await sdk.mcpConnections.isOrgEnabled('zero');
    } catch (error) {
      logger.warn(
        `[runTask] Failed to check Zero integration enablement: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (zeroIntegrationEnabled) {
      try {
        await installZeroCli(logger);
      } catch (error) {
        logger.warn(
          `[runTask] Failed to install Zero CLI: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const runtimeInstanceSkills = await instanceSkills
      .listForRuntime()
      .catch(() => {
        throw new Error(
          'Failed to fetch instance skills; task startup stopped.',
        );
      });

    const skillsActivated = activateSkillsFolder({
      homeDir,
      sourceHomeDir: workerHomeDir,
      skillsFolderName: selectedSkillsFolder,
      manualSkills: environmentConfig?.manualSkills,
      instanceSkills: runtimeInstanceSkills,
      repoLocalSkills,
      excludeSkillNames: [
        ...FAST_ONLY_PACKAGED_SKILL_INVOCATIONS,
        ...(zeroIntegrationEnabled ? [] : ['zero']),
        ...(jevgrepEnabled ? [] : ['jevgrep']),
        ...(judgementEnabled ? [] : ['judgement']),
      ],
    });

    if (skillsActivated) {
      logger.info(
        `[runTask] Activated '${selectedSkillsFolder}' skills folder into .agents/skills`,
      );
    }

    const integrations: IntegrationMcpOptions = {};

    try {
      const { servers } = await sdk.mcpConnections.getMcpServerConfigs();

      if (Object.keys(servers).length > 0) {
        integrations.userMcpServers = servers;
      }
    } catch (error) {
      logger.warn(
        `[runTask] Failed to fetch user MCP server configs: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let deploymentMcpServers:
      | Record<
          string,
          { command: string; args?: string[]; env?: Record<string, string> }
        >
      | undefined;

    try {
      const { servers } = await sdk.mcpConnections.getCustomStdioMcpServers();

      if (Object.keys(servers).length > 0) {
        deploymentMcpServers = servers;
      }
    } catch (error) {
      logger.warn(
        `[runTask] Failed to fetch custom stdio MCP server configs: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const slackReplyContext = getSlackReplyContext(taskRun);
    const communicationReplyContext = getCommunicationReplyContext(taskRun);
    Object.assign(runtimeEnv, getFastAgentChildRuntimeEnv(taskRun));
    if (slackReplyContext?.threadTs) {
      runtimeEnv.ROOMOTE_SLACK_CHANNEL = slackReplyContext.channel;
      runtimeEnv.ROOMOTE_SLACK_THREAD_TS = slackReplyContext.threadTs;
    }
    const mcpTaskEnv = buildMcpTaskEnv({
      runtimeEnv,
      unsanitizedEnv,
      slackReplyContext,
      communicationReplyContext,
    });
    if (mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE) {
      runtimeEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE =
        mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE;
      mkdirSync(
        dirname(mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE),
        {
          recursive: true,
        },
      );
      const startedAtMs = Date.now();
      const initialTurnMessageTs = getInitialSlackTurnMessageTs(taskRun);
      writeFileSync(
        mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
        JSON.stringify({
          startedAtMs,
          currentTurnRequiresInitialAck:
            shouldRequireInitialAckOnInitialTurn(taskRun),
          ...getReplySatisfactionPolicyState(taskRun),
          ...(initialTurnMessageTs
            ? {
                currentTurnMessageTs: initialTurnMessageTs,
                currentTurnStartedAtMs: startedAtMs,
                currentTurnReactionsAllowed:
                  shouldAllowEmojiReactionOnInitialTurn(taskRun),
              }
            : {}),
        }),
        'utf8',
      );
    }

    const sandboxInstruction = buildSandboxInstruction(
      Boolean(environmentConfig?.initialUrl),
      environmentConfig,
      {
        envVars,
        backgroundEnvironmentSetupPending:
          backgroundEnvironmentSetup?.hasPendingBackgroundSetup ?? false,
      },
    );
    const environmentInstructions = formatEnvironmentInstructions(
      combineAgentInstructions({
        orgAgentInstructions,
        environmentAgentInstructions: agentInstructions,
        workspaceReadinessWarnings,
        sandboxInstruction,
      }),
    );
    const harnessDeveloperInstructions =
      [
        buildRoomoteSystemPrompt(
          resolveRoomoteReleaseVersion(
            process.env.RELEASE_PRODUCT_VERSION,
            process.env.RELEASE_VERSION,
            packageJson.version,
          ),
          {
            reportConsumer: getTaskReportConsumerFromPayload(taskRun.payload),
            commitSha: resolveWorkerReleaseMetadata().workerCommit,
            appEnv: process.env.ROOMOTE_RELEASE_APP_ENV,
            privacy: task?.privacy,
          },
        ),
        harnessInstructions,
        environmentInstructions,
      ]
        .filter((value): value is string => Boolean(value))
        .join('\n\n') || undefined;

    writeSharedWorkspaceAgentsFile({
      workspacePath,
      usesSharedWorkspaceRoot,
      repoPaths,
      onDemandRepositories,
    });

    const taskCancellation = new TaskCancellationController({
      runId: taskRun.id,
      logger,
      externalCancelSignal,
    });
    const cancelSignal = taskCancellation.signal;
    let harnessManager: HarnessManager | undefined = undefined;

    await sdk.taskRuns.update({
      id: taskRun.id,
      status: RunStatus.Connecting,
    });
    await callbacks.onStatus?.(taskRun, RunStatus.Connecting, context);

    const recordWorkerRuntimeEvent = createWorkerRuntimeEventRecorder({
      runId: taskRun.id,
      logger,
    });
    for (const repositoryPath of Object.values(repoPaths ?? {})) {
      await installRepositoryJudgement(repositoryPath, logger);
    }
    const persistRuntimeState = createRuntimeStatePersister(
      taskRun.id,
      recordWorkerRuntimeEvent,
    );
    const requestHarnessReconnect = async (options: {
      reason: string;
      afterCurrentTurn?: boolean;
    }) => await harness.requestReconnect?.(options);
    const refreshActorScopedIntegrations = createActorScopedMcpRefresher({
      taskRun,
      integrations,
      requestReconnect: async (options) =>
        await requestHarnessReconnect?.(options),
      logger,
    });

    let lastPreparedActorUserId: string | null = taskRun.actingUserId ?? null;
    let gitAuthorSyncPending = false;
    const getLastKnownActorUserId = () => lastPreparedActorUserId;
    const hasPendingGitAuthorSync = () => gitAuthorSyncPending;
    const onActorSynced = (userId: string | null) => {
      lastPreparedActorUserId = userId;
      gitAuthorSyncPending = false;
    };
    const onGitAuthorSyncFailed = () => {
      gitAuthorSyncPending = true;
    };
    const notifyMismatchSkipped = createActorMismatchSkipNotifier({
      runId: taskRun.id,
      logger,
    });

    const prepareActorScopedTurn = async (
      targetUserId?: string,
      options?: {
        allowMcpReconnect?: boolean;
        deferReconnectUntilTurnBoundary?: boolean;
        onMismatch?: ActorMismatchPolicy;
      },
    ) =>
      await prepareActorScopedTurnHelper({
        runId: taskRun.id,
        targetUserId,
        workingDirectory: workspacePath,
        logPrefix: '[runTask]',
        allowMcpReconnect: options?.allowMcpReconnect,
        deferReconnectUntilTurnBoundary:
          options?.deferReconnectUntilTurnBoundary,
        onMismatch: options?.onMismatch,
        getLastKnownActorUserId,
        hasPendingGitAuthorSync,
        onActorSynced,
        onGitAuthorSyncFailed,
        notifyMismatchSkipped,
        logger,
        refreshActorScopedIntegrations,
      });

    let pendingTaskModelSettingsRestart = false;

    const applyTaskModelSettingsUpdate = async (): Promise<{
      application: 'restarted' | 'deferred' | 'unavailable';
    }> => {
      const freshRun = await sdk.taskRuns.findFirstById(taskRun.id);

      if (freshRun?.payload && typeof freshRun.payload === 'object') {
        taskRun.payload = freshRun.payload;
      }

      const phase = harnessManager?.getStatus().phase ?? 'idle';

      if (phase === 'shutting_down' || phase === 'stopped') {
        return { application: 'unavailable' };
      }

      if (
        phase === 'running' ||
        phase === 'waiting_for_user_input' ||
        !harness.requestReconnect
      ) {
        pendingTaskModelSettingsRestart = true;
        return { application: 'deferred' };
      }

      await harness.requestReconnect({
        reason: 'Task model settings updated',
      });
      return { application: 'restarted' };
    };

    const prepareQueuedPromptActorScope = async (
      targetUserId?: string,
      delivery?: {
        kind: 'queuedPrompt' | 'userInputAnswer';
        clientMessageId?: string;
      },
    ) => {
      if (
        pendingTaskModelSettingsRestart &&
        delivery?.kind !== 'userInputAnswer'
      ) {
        pendingTaskModelSettingsRestart = false;
        return {
          shouldReconnect: true,
          reason: 'Applying updated task model settings before the next turn',
        };
      }

      const finishQueuedPromptPreparation = async (result: {
        shouldReconnect: boolean;
        reason?: string;
      }) => {
        const clientMessageId = delivery?.clientMessageId;
        if (result.shouldReconnect || delivery?.kind !== 'queuedPrompt') {
          return result;
        }

        try {
          if (!clientMessageId?.startsWith('slack:')) {
            await sdk.taskRuns.clearActiveSlackReplyTarget({
              runId: taskRun.id,
            });
            delete context.slackReplyTarget;
            return result;
          }

          const activeTarget = await sdk.taskRuns.activateSlackReplyTarget({
            runId: taskRun.id,
            messageTs: clientMessageId.slice('slack:'.length),
          });
          if (!activeTarget) {
            delete context.slackReplyTarget;
            logger.warn(
              `[runTask] Slack reply target authorization is missing for ${clientMessageId}; delivering with canonical routing`,
            );
          } else {
            context.slackReplyTarget = activeTarget;
            recordChatTurnStart({
              turnMessageTs: clientMessageId.slice('slack:'.length),
              allowReaction: activeTarget.reactionsAllowed,
              sessionId: pollingState.sessionId,
              stateFilePath:
                mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
            });
          }
          return result;
        } catch (error) {
          if (isMissingSlackReplyTargetProcedureError(error)) {
            delete context.slackReplyTarget;
            logger.warn(
              `[runTask] Slack reply target procedures are unavailable on this API (rolled-back release?); delivering with canonical routing`,
            );
            return result;
          }

          return {
            shouldReconnect: false,
            shouldBlockPrompt: true,
            reason: `Slack reply target activation failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          };
        }
      };

      if (!targetUserId) {
        return finishQueuedPromptPreparation({
          shouldReconnect: false,
        });
      }

      const syncResult = await syncActorScopedTurnState({
        runId: taskRun.id,
        targetUserId,
        workingDirectory: workspacePath,
        logPrefix: '[runTask]',
        onMismatch: 'skip',
        getLastKnownActorUserId,
        hasPendingGitAuthorSync,
        onActorSynced,
        onGitAuthorSyncFailed,
        notifyMismatchSkipped,
        logger,
      });

      if (!syncResult.ok) {
        return {
          shouldReconnect: false,
          shouldBlockPrompt: true,
          reason:
            'actor-scoped turn delivery is blocked until actingUserId can be synchronized',
        };
      }

      if (syncResult.skippedMismatch) {
        return {
          shouldReconnect: false,
          shouldSkipPrompt: true,
          reason:
            'queued prompt sender is not the server-side acting user; the prompt was skipped',
        };
      }

      const refreshResult = await refreshActorScopedIntegrations(
        syncResult.effectiveUserId ?? undefined,
        {
          skipReconnect: true,
        },
      );

      if (refreshResult.didFail) {
        if (!refreshResult.actorChanged) {
          return finishQueuedPromptPreparation({
            shouldReconnect: false,
            reason:
              refreshResult.reason ??
              'actor-scoped MCP refresh failed for the current actor; continuing with existing MCP state',
          });
        }

        return {
          shouldReconnect: false,
          shouldBlockPrompt: true,
          reason:
            refreshResult.reason ??
            'actor-scoped MCP refresh must succeed before the queued prompt can run',
        };
      }

      return finishQueuedPromptPreparation({
        shouldReconnect: refreshResult.didChange,
        reason: refreshResult.reason,
      });
    };

    const {
      harness,
      getSubprocess,
      unsubscribe: unsubscribeHarness,
      flushPendingCompletionEvents,
      markFallbackTargetUnavailable,
    } = await createHarness({
      harnessType,
      workspacePath,
      runtimeEnv,
      harnessSessionId,
      cancelSignal,
      integrations,
      mcpTaskEnv,
      environmentMcpServers: environmentConfig?.mcpServers,
      deploymentMcpServers,
      operatorEnvVars: Object.fromEntries(
        Object.entries(userEnvVars ?? {}).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      taskRun,
      userAttentionNotificationsEnabled,
      developerInstructionsContent: harnessDeveloperInstructions,
      callbacks,
      context,
      logger,
      prepareQueuedPromptActorScope,
    });
    pollingState.isConnected = harness.isConnected;
    const unconfirmedFallbacks = new Set<string>();
    type ModelFallbackRequest = HarnessEvents['modelFallbackRequested'][0];
    type TaskFallbackRequest = ModelFallbackRequest & {
      role: Exclude<ModelFallbackRequest['role'], 'orchestration'>;
    };
    const persistFallbackSwitch = async (
      request: TaskFallbackRequest,
    ): Promise<boolean> => {
      const { role } = request;
      const { saved, payload } = await persistModelFallback({
        request,
        runId: taskRun.id,
        taskId: taskRun.taskId,
        taskRuns: sdk.taskRuns,
        logger,
      });
      const fallbackKey = `${role}:${request.toModelId}`;
      if (payload) {
        taskRun.payload = payload;
      } else if (!saved || unconfirmedFallbacks.has(fallbackKey)) {
        markFallbackTargetUnavailable(role, request.toModelId);
      } else {
        unconfirmedFallbacks.add(fallbackKey);
      }
      return payload !== null;
    };

    const pendingFallbackRequests: TaskFallbackRequest[] = [];
    let handlingFallbackRequests = false;
    harness.on('modelFallbackRequested', async (incomingRequest) => {
      const { role } = incomingRequest;
      if (role === 'orchestration') return;
      pendingFallbackRequests.push({ ...incomingRequest, role });
      if (handlingFallbackRequests) return;

      const switchedAgentTypes = new Set<string>();
      let needsGeneralRecovery = false;
      handlingFallbackRequests = true;
      try {
        while (pendingFallbackRequests.length > 0) {
          let switched = false;
          let request = pendingFallbackRequests.shift();
          while (request) {
            const applied = await persistFallbackSwitch(request);
            switched ||= applied;
            if (applied && request.agentType) {
              switchedAgentTypes.add(request.agentType);
            } else {
              needsGeneralRecovery = true;
            }
            request = pendingFallbackRequests.shift();
          }

          const reconnectReason = switched
            ? 'Switching to fallback model'
            : 'Recovering after model fallback failed to persist';
          for (let attempt = 1; attempt <= 2; attempt += 1) {
            try {
              await harness.requestReconnect?.({ reason: reconnectReason });
              break;
            } catch (error) {
              logger.error(
                `[runTask] Failed to reconnect after a model fallback (attempt ${attempt}/2): ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      } finally {
        handlingFallbackRequests = false;
      }

      const phase = harnessManager?.getStatus().phase;
      if (phase === 'stopped' || phase === 'shutting_down') return;

      harness.sendCommand({
        commandName: TaskCommandName.SendMessage,
        data: {
          text: [
            ...(needsGeneralRecovery
              ? [buildInferenceProviderRecoveryPrompt()]
              : []),
            ...[...switchedAgentTypes].map(
              (agentType) =>
                `The ${agentType} delegation failed because its provider was unavailable. Its model fallback is active now. Re-run that delegation and continue without repeating completed work.`,
            ),
          ].join('\n\n'),
          visibleInTranscript: false,
          source: 'model-fallback-recovery',
        },
      });
    });

    const sandboxTimeoutMs =
      Number(process.env.SANDBOX_TIMEOUT_MS) || SANDBOX_TIMEOUT_MS;

    const sandboxExpiresAtMs = Number(process.env.SANDBOX_EXPIRES_AT_MS);

    const defaultKeepaliveMs =
      workerEnv.appEnv === 'development'
        ? DEFAULT_KEEPALIVE_DEV_MS
        : DEFAULT_KEEPALIVE_MS;

    const keepaliveMs =
      keepaliveMsOverride ??
      taskRun.keepaliveMs ??
      getDefaultKeepaliveMs({
        taskType: taskRun.payloadKind,
        appEnv:
          (workerEnv.appEnv as
            | 'development'
            | 'preview'
            | 'production'
            | 'test'
            | undefined) ?? null,
        defaultKeepaliveMs,
        delegatedKeepaliveMs: DEFAULT_DELEGATED_KEEPALIVE_MS,
        sandboxTimeoutMs,
      });

    harnessManager = new HarnessManager({
      harness,
      keepaliveMs,
      sandboxTimeoutMs,
      sandboxExpiresAtMs: Number.isFinite(sandboxExpiresAtMs)
        ? sandboxExpiresAtMs
        : undefined,
      runId: taskRun.id,
      taskId: taskRun.taskId,
      logger,
      callbacks: {
        onTaskCompletionSettled: async (completionId: string) => {
          await settleMissingChatCloseoutFallback(context, completionId);
          if (userAttentionNotificationsEnabled) {
            await sdk.taskRuns.notifyUserAttention({
              id: taskRun.id,
              kind: 'result_ready',
              presentationKind: 'response',
              eventId: completionId,
            });
          }
        },
        onStart: async (taskId: string) => {
          try {
            await sdk.taskRuns.setHarnessSessionId({
              runId: taskRun.id,
              harnessSessionId: taskId,
            });
          } catch (error) {
            logger.warn(
              `[runTask] Failed to persist harness session ID for task run ${taskRun.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }

          await stampRuntimeTaskStartedAt();

          const existingResult =
            taskRun.result &&
            typeof taskRun.result === 'object' &&
            !Array.isArray(taskRun.result)
              ? (taskRun.result as Record<string, unknown>)
              : {};

          const existingRuntimeTaskId =
            typeof existingResult.runtimeTaskId === 'string'
              ? existingResult.runtimeTaskId
              : null;

          if (existingRuntimeTaskId !== taskId) {
            const nextResult = { ...existingResult, runtimeTaskId: taskId };
            await sdk.taskRuns.update({ id: taskRun.id, result: nextResult });
            taskRun.result = nextResult;
          }

          await recordWorkerRuntimeEvent({
            eventType: 'started',
            message: `Registered runtime task ${taskId} for task run #${taskRun.id}.`,
            details: {
              runtimeTaskId: taskId,
              harness: harnessType,
              resumedFromSnapshot: Boolean(harnessSessionId),
            },
          });

          await callbacks.onStart?.(taskRun, taskId, context);
        },
        onExit: async () => {
          await recordWorkerRuntimeEvent({
            eventType: 'decision',
            message: `Worker onExit started for task run #${taskRun.id}.`,
            details: {
              runtimeTaskId: harnessManager?.getStatus().sessionId ?? null,
            },
          });
          await persistRuntimeState.flush();
          await recordWorkerRuntimeEvent({
            eventType: 'decision',
            message: `Worker onExit finished runtime-state flush for task run #${taskRun.id}.`,
          });
          await flushPendingCompletionEvents();
          await sdk.taskRuns.done({
            id: taskRun.id,
            status: RunStatus.Idle,
          });
          await callbacks.onStatus?.(taskRun, RunStatus.Idle, context);
        },
      },
    });
    taskCancellation.bindCancelTask(() => {
      harnessManager?.cancelTask({ terminate: true });
    });
    let pendingEnvironmentSetupOutcome:
      | EnvironmentSetupSettledOutcome
      | undefined;
    let runtimeTaskStartedForSetupNotice = false;

    const deliverEnvironmentSetupNotice = async () => {
      const currentManager = harnessManager;
      const outcome = pendingEnvironmentSetupOutcome;

      if (!currentManager || !outcome || !runtimeTaskStartedForSetupNotice) {
        return;
      }

      const phase = currentManager.getStatus().phase;

      if (phase === 'waiting_for_user_input') {
        return;
      }

      const wakeFromIdle = phase === 'waiting_for_prompt';

      if (phase !== 'running' && !wakeFromIdle) {
        pendingEnvironmentSetupOutcome = undefined;
        return;
      }

      pendingEnvironmentSetupOutcome = undefined;

      const sent = currentManager.sendFollowUpPrompt({
        prompt: wakeFromIdle
          ? buildEnvironmentSetupSettledWakePrompt(outcome)
          : buildEnvironmentSetupSettledPrompt(outcome),
        visibleInTranscript: false,
        source: 'environment-setup',
      });

      if (!sent) {
        pendingEnvironmentSetupOutcome ??= outcome;
      }

      void recordWorkerRuntimeEvent({
        eventType: 'decision',
        message: `Background environment setup settled (${outcome.status}) while task run #${taskRun.id} was ${wakeFromIdle ? 'idle' : 'running'}; in-session ${wakeFromIdle ? 'wake-up' : 'notification'} ${sent ? 'delivered' : 'was not accepted by the harness'}.`,
        details: {
          reason: 'background_environment_setup_notification',
          outcome: outcome.status,
          delivered: sent,
          wakeFromIdle,
        },
      });
    };

    backgroundEnvironmentSetup?.onSettled((outcome) => {
      pendingEnvironmentSetupOutcome = outcome;
      void deliverEnvironmentSetupNotice();
    });
    harnessManager.on('taskStateEvent', (eventName) => {
      if (eventName === 'taskStarted') {
        runtimeTaskStartedForSetupNotice = true;
        void deliverEnvironmentSetupNotice();
      }
    });
    harnessManager.on('stateChange', () => {
      void deliverEnvironmentSetupNotice();
    });
    harnessManager.on('taskStateEvent', (eventName) => {
      void recordWorkerRuntimeEvent({
        eventType: 'decision',
        message: `Observed harness task state event ${eventName} for task run #${taskRun.id}.`,
        details: buildWorkerTaskEventDetails({
          eventName,
          taskPhase: harnessManager.getStatus().phase ?? null,
          isConnected: harnessManager.getStatus().isConnected,
          runtimeTaskId: harnessManager.getStatus().sessionId,
        }),
      });
    });
    harnessManager.on('shutdown', (state) => {
      const sleepAt = harnessManager.getSleepAt();

      void recordWorkerRuntimeEvent({
        eventType: 'decision',
        message: `Harness manager signaled shutdown for task run #${taskRun.id}.`,
        details: buildWorkerRuntimeStateDetails({
          reason: 'harness_shutdown',
          taskPhase: harnessManager.getStatus().phase ?? null,
          sleepAt,
          keepaliveMs,
          sandboxTimeoutMs,
          sandboxExpiresAtMs: Number.isFinite(sandboxExpiresAtMs)
            ? sandboxExpiresAtMs
            : undefined,
          isConnected: harnessManager.getStatus().isConnected,
          runtimeTaskId: state.sessionId,
          cancelTriggeredAt: state.cancelTriggeredAt,
          lastMessageAt: state.lastMessageAt,
          taskFinishedAt: state.taskFinishedAt,
          taskAbortedAt: state.taskAbortedAt,
          clientDisconnectedAt: state.clientDisconnectedAt,
          lastErrorMessage: state.lastErrorMessage,
        }),
      });
    });

    let deferredResumePromptRetryTimer: NodeJS.Timeout | null = null;

    const stampRuntimeTaskStartedAt = async () => {
      try {
        await sdk.taskRuns.stampMilestone({
          runId: taskRun.id,
          field: 'runtimeTaskStartedAt',
        });
      } catch (error) {
        logger.warn(
          `[runTask] Failed to stamp runtimeTaskStartedAt for task run ${taskRun.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    const clearDeferredResumePromptRetryTimer = () => {
      if (!deferredResumePromptRetryTimer) {
        return;
      }

      clearTimeout(deferredResumePromptRetryTimer);
      deferredResumePromptRetryTimer = null;
    };

    const updateDeferredResumePromptResult = async (options: {
      accepted: boolean;
    }) => {
      const latestResult =
        taskRun.result &&
        typeof taskRun.result === 'object' &&
        !Array.isArray(taskRun.result)
          ? (taskRun.result as Record<string, unknown>)
          : {};

      const nextResult = {
        ...latestResult,
        deferredResumePromptAccepted: options.accepted,
        ...(options.accepted
          ? {
              deferredResumePromptAcceptedAt: new Date().toISOString(),
            }
          : {}),
      };

      if (!options.accepted) {
        delete nextResult.deferredResumePromptAcceptedAt;
      }

      await sdk.taskRuns.update({ id: taskRun.id, result: nextResult });
      taskRun.result = nextResult;
    };

    const scheduleDeferredResumePromptRetry = (options: {
      prompt: string;
      images?: string[];
      workflowPhase?: string;
      source?: string;
      clientMessageId?: string;
      userId?: string;
    }) => {
      if (deferredResumePromptRetryTimer) {
        return;
      }

      logger.info(
        `[runTask] Retrying blocked deferred resume prompt for task run ${taskRun.id} in ${DEFERRED_RESUME_PROMPT_RETRY_MS}ms`,
      );

      deferredResumePromptRetryTimer = setTimeout(() => {
        deferredResumePromptRetryTimer = null;
        void deliverDeferredResumePrompt(options);
      }, DEFERRED_RESUME_PROMPT_RETRY_MS);
      deferredResumePromptRetryTimer.unref?.();
    };

    const deliverDeferredResumePrompt = async (options: {
      prompt: string;
      images?: string[];
      workflowPhase?: string;
      source?: string;
      clientMessageId?: string;
      userId?: string;
    }) => {
      const deferredPromptPrep = await prepareActorScopedTurn(options.userId, {
        onMismatch: 'skip',
      });

      if (deferredPromptPrep === false) {
        logger.info(
          `[runTask] Deferred resume prompt blocked for task run ${taskRun.id}; keeping it queued for retry`,
        );
        scheduleDeferredResumePromptRetry(options);
        return false;
      }

      if (deferredPromptPrep.skippedMismatch) {
        clearDeferredResumePromptRetryTimer();
        await updateDeferredResumePromptResult({ accepted: false });
        logger.warn(
          `[runTask] Deferred resume prompt skipped for task run ${taskRun.id}: sender is not the server-side acting user`,
        );
        return false;
      }

      clearDeferredResumePromptRetryTimer();

      const workflowPhase =
        options.workflowPhase ?? getFollowUpWorkflowPhase(options.prompt);
      const queued = harnessManager.sendFollowUpPrompt({
        prompt: options.prompt,
        images: options.images,
        ...(workflowPhase ? { workflowPhase } : {}),
        autoSteerWhenQueued: true,
        source: options.source,
        clientMessageId: options.clientMessageId,
        userId: deferredPromptPrep.effectiveUserId ?? undefined,
      });

      if (queued) {
        recordSandboxPromptSlackTurnStart({
          clientMessageId: options.clientMessageId,
          source: options.source,
          stateFilePath: mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
        });
        await updateDeferredResumePromptResult({ accepted: true });
        logger.info(
          `[runTask] Deferred resume prompt accepted for task run ${taskRun.id}`,
        );
        return true;
      }

      await updateDeferredResumePromptResult({ accepted: false });
      logger.info(
        `[runTask] Deferred resume prompt rejected for task run ${taskRun.id}`,
      );
      return false;
    };

    const sendPrompt = async (options: {
      prompt: string;
      images?: string[];
      workflowPhase?: string;
      autoSteerWhenQueued?: boolean;
      queueOnly?: boolean;
      visibleInTranscript?: boolean;
      source?: string;
      userId?: string;
      userName?: string;
      userImageUrl?: string;
      clientMessageId?: string;
    }) => {
      const workflowPhase =
        options.workflowPhase ?? getFollowUpWorkflowPhase(options.prompt);

      return harnessManager.sendFollowUpPrompt({
        ...options,
        ...(workflowPhase ? { workflowPhase } : {}),
      });
    };

    const deliveredTaskFollowUpIds = new Set<string>();
    let taskFollowUpDrainPromise: Promise<void> | null = null;
    const drainTaskFollowUps = async (): Promise<void> => {
      if (taskFollowUpDrainPromise) {
        return taskFollowUpDrainPromise;
      }

      taskFollowUpDrainPromise = (async () => {
        const queued = await sdk.taskRuns.peekTaskFollowUps({
          runId: taskRun.id,
        });

        for (const { raw, message } of queued) {
          if (!message) {
            logger.warn(
              `[runTask] Dropping unparseable queued task follow-up for run ${taskRun.id}`,
            );
            await sdk.taskRuns.removeTaskFollowUp({ runId: taskRun.id, raw });
            continue;
          }

          if (deliveredTaskFollowUpIds.has(message.clientMessageId)) {
            await sdk.taskRuns.removeTaskFollowUp({ runId: taskRun.id, raw });
            continue;
          }

          const status = harnessManager.getStatus();
          const hasRuntimeSession = Boolean(status.sessionId);

          if (
            !hasRuntimeSession &&
            message.deliveryMode === 'steer' &&
            status.phase !== 'waiting_for_prompt'
          ) {
            return;
          }

          const isEmptySession =
            !hasRuntimeSession && status.phase === 'waiting_for_prompt';
          const queueOnly =
            !isEmptySession &&
            message.deliveryMode === 'send' &&
            (status.phase === 'running' ||
              status.phase === 'waiting_for_user_input');
          const promptOptions = {
            prompt: message.prompt,
            images: message.images,
            source: message.source,
            userId: message.userId,
            clientMessageId: message.clientMessageId,
          };

          let sent: boolean;

          if (queueOnly) {
            sent = await sendPrompt({ ...promptOptions, queueOnly: true });
          } else {
            const actorChanged = Boolean(
              message.userId && message.userId !== getLastKnownActorUserId(),
            );
            const prepared = await prepareActorScopedTurn(message.userId, {
              ...(isEmptySession ? {} : { allowMcpReconnect: actorChanged }),
              onMismatch: 'skip',
            });

            if (prepared === false) {
              return;
            }

            if (prepared.skippedMismatch) {
              await sdk.taskRuns.removeTaskFollowUp({ runId: taskRun.id, raw });
              continue;
            }

            sent = isEmptySession
              ? harnessManager.startNewTaskFromPrompt({
                  ...promptOptions,
                  workflowPhase:
                    getFollowUpWorkflowPhase(message.prompt) ?? undefined,
                })
              : await sendPrompt({
                  ...promptOptions,
                  autoSteerWhenQueued: message.deliveryMode === 'steer',
                });
          }

          if (!sent) {
            return;
          }

          deliveredTaskFollowUpIds.add(message.clientMessageId);
          await sdk.taskRuns.removeTaskFollowUp({ runId: taskRun.id, raw });
        }
      })().finally(() => {
        taskFollowUpDrainPromise = null;
      });

      return taskFollowUpDrainPromise;
    };

    const deliverQueuedSnapshotResumeSlackMessages = async (
      messages: QueuedSnapshotResumeSlackMessage[],
    ) => {
      if (messages.length === 0) {
        return;
      }

      const deliveryOrder = [...messages].reverse();
      let index = 0;

      while (index < deliveryOrder.length) {
        const message = deliveryOrder[index]!;
        const turnPrep = await prepareActorScopedTurn(message.userId, {
          allowMcpReconnect:
            !pollingState.phase ||
            pollingState.isConnected === false ||
            pollingState.phase === 'waiting_for_prompt',
          onMismatch: 'skip',
        });

        if (turnPrep === false) {
          const remainingQueueOrder = [...deliveryOrder.slice(index)].reverse();
          await prependSlackMessages(taskRun.id, remainingQueueOrder);
          logger.warn(
            `[runTask] Requeued ${remainingQueueOrder.length} embedded Slack resume message(s) for task run ${taskRun.id} because actor-scoped turn preparation is blocked`,
          );
          return;
        }

        if (turnPrep.skippedMismatch) {
          index += 1;
          continue;
        }

        const prompt =
          message.formattedPrompt ??
          wrapSlackMessage(stripLeadingSlackProductMention(message.text), {
            ts: message.ts,
          });
        const sent = await sendPrompt({
          prompt,
          images: message.images,
          autoSteerWhenQueued: true,
          source: 'slack',
          userId: turnPrep.effectiveUserId ?? undefined,
        });

        if (!sent) {
          const remainingQueueOrder = [...deliveryOrder.slice(index)].reverse();
          await prependSlackMessages(taskRun.id, remainingQueueOrder);
          logger.warn(
            `[runTask] Requeued ${remainingQueueOrder.length} embedded Slack resume message(s) for task run ${taskRun.id} after follow-up delivery failed`,
          );
          return;
        }

        recordChatTurnStart({
          turnMessageTs: message.ts,
          allowReaction: message.turnPolicy?.reactionsAllowed,
          sessionId: pollingState.sessionId,
          stateFilePath: mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
        });

        index += 1;
      }

      logger.info(
        `[runTask] Delivered ${deliveryOrder.length} embedded Slack resume message(s) for task run ${taskRun.id}`,
      );
    };

    const requeueQueuedSnapshotResumeCommunicationMessages = async (
      messages: QueuedSnapshotResumeCommunicationMessage[],
    ) => {
      const messagesByProvider = new Map<
        CommunicationProvider,
        QueuedCommunicationMessage[]
      >();

      for (const message of messages) {
        const providerMessages = messagesByProvider.get(message.provider) ?? [];
        providerMessages.push(message);
        messagesByProvider.set(message.provider, providerMessages);
      }

      await Promise.all(
        Array.from(messagesByProvider.entries()).map(([provider, messages]) =>
          prependCommunicationMessages(provider, taskRun.id, messages),
        ),
      );
    };

    const deliverQueuedSnapshotResumeCommunicationMessages = async (
      messages: QueuedSnapshotResumeCommunicationMessage[],
    ) => {
      if (messages.length === 0) {
        return;
      }

      const deliveryOrder = [...messages].reverse();
      let index = 0;

      while (index < deliveryOrder.length) {
        const message = deliveryOrder[index]!;
        const turnPrep = await prepareActorScopedTurn(message.userId, {
          allowMcpReconnect:
            !pollingState.phase ||
            pollingState.isConnected === false ||
            pollingState.phase === 'waiting_for_prompt',
          onMismatch: 'skip',
        });

        if (turnPrep === false) {
          const remainingQueueOrder = [...deliveryOrder.slice(index)].reverse();
          await requeueQueuedSnapshotResumeCommunicationMessages(
            remainingQueueOrder,
          );
          logger.warn(
            `[runTask] Requeued ${remainingQueueOrder.length} embedded communication resume message(s) for task run ${taskRun.id} because actor-scoped turn preparation is blocked`,
          );
          return;
        }

        if (turnPrep.skippedMismatch) {
          index += 1;
          continue;
        }

        const prompt =
          message.formattedPrompt ??
          (message.provider === 'slack'
            ? wrapSlackMessage(stripLeadingSlackProductMention(message.text), {
                ts: message.ts,
              })
            : wrapCommunicationMessage(message.provider, message));
        const sent = await sendPrompt({
          prompt,
          images: message.images,
          autoSteerWhenQueued: true,
          source: message.provider,
          userId: turnPrep.effectiveUserId ?? undefined,
          clientMessageId: `${message.provider}:${message.ts}`,
        });

        if (!sent) {
          const remainingQueueOrder = [...deliveryOrder.slice(index)].reverse();
          await requeueQueuedSnapshotResumeCommunicationMessages(
            remainingQueueOrder,
          );
          logger.warn(
            `[runTask] Requeued ${remainingQueueOrder.length} embedded communication resume message(s) for task run ${taskRun.id} after follow-up delivery failed`,
          );
          return;
        }

        if (
          message.provider === 'slack' ||
          message.provider === 'telegram' ||
          message.provider === 'teams' ||
          message.provider === 'discord'
        ) {
          recordChatTurnStart({
            turnMessageTs: message.ts,
            allowReaction: message.turnPolicy?.reactionsAllowed,
            sessionId: pollingState.sessionId,
            stateFilePath:
              mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
          });
        }

        index += 1;
      }

      logger.info(
        `[runTask] Delivered ${deliveryOrder.length} embedded communication resume message(s) for task run ${taskRun.id}`,
      );
    };

    const deliverQueuedSnapshotResumeLinearMessages = async (
      messages: LinearSessionMessage[],
    ) => {
      if (messages.length === 0) {
        return;
      }

      for (const [index, message] of messages.entries()) {
        const text =
          message.action === 'prompted' &&
          message.payload.agentActivity?.content?.body
            ? message.payload.agentActivity.content.body
            : message.payload.agentSession.issue.description || '';

        const turnPrep = await prepareActorScopedTurn(message.userId, {
          allowMcpReconnect:
            !pollingState.phase ||
            pollingState.isConnected === false ||
            pollingState.phase === 'waiting_for_prompt',
          onMismatch: 'skip',
        });

        if (turnPrep === false) {
          const remainingMessages = messages.slice(index);
          await prependLinearMessages(taskRun.id, remainingMessages);
          logger.warn(
            `[runTask] Requeued ${remainingMessages.length} embedded Linear resume message(s) for task run ${taskRun.id} because actor-scoped turn preparation is blocked`,
          );
          return;
        }

        if (turnPrep.skippedMismatch) {
          continue;
        }

        const sent = await sendPrompt({
          prompt: text,
          source: 'linear',
          userId: turnPrep.effectiveUserId ?? undefined,
        });

        if (!sent) {
          const remainingMessages = messages.slice(index);
          await prependLinearMessages(taskRun.id, remainingMessages);
          logger.warn(
            `[runTask] Requeued ${remainingMessages.length} embedded Linear resume message(s) for task run ${taskRun.id} after follow-up delivery failed`,
          );
          return;
        }
      }

      logger.info(
        `[runTask] Delivered ${messages.length} embedded Linear resume message(s) for task run ${taskRun.id}`,
      );
    };

    const answerUserInputRequest = (options: {
      requestId: string;
      answers: AcpRequestUserInputAnswers;
      userId?: string;
    }) => harnessManager.answerUserInputRequest(options);

    const sandboxServer = createServer({
      port: SANDBOX_SERVER_PORT,
      workingDirectory: workspacePath,
      harnessLogger: logger,
      userEnv: () =>
        buildJudgementTerminalEnv(
          buildJevgrepTerminalEnv(
            workerEnv.buildUserFacingEnv(),
            runtimeEnv,
            homeDir,
          ),
          runtimeEnv,
          homeDir,
        ),
      harness,
      harnessManager,
      runId: taskRun.id,
      taskRunTaskId: taskRun.taskId,
      slackReplySatisfactionStateFile:
        mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
      codingHarness: harnessType,
      workerEnv,
      taskRuntime: { homeDir, runtimeEnv },
      allowTerminal: runtimeEnv.ROOMOTE_TASK_TERMINAL === 'true',
      prepareActorScopedTurn,
      applyTaskModelSettingsUpdate,
      validateToken,
    });

    logger.log(
      `[runTask] Sandbox server started on port ${SANDBOX_SERVER_PORT}`,
    );

    await sdk.taskRuns.update({
      id: taskRun.id,
      status: RunStatus.Running,
    });
    await callbacks.onStatus?.(taskRun, RunStatus.Running, context);

    syncPollingState(harnessManager, pollingState, persistRuntimeState);

    logger.info(
      `[runTask] Initial input: promptChars=${initialPrompt.length} imageCount=${images?.length ?? 0} harnessSessionId=${harnessSessionId ?? 'none'}`,
    );

    if (taskCancellation.signal.aborted) {
      logger.info(
        `[runTask] Skipping initial task start for task run ${taskRun.id} because cancellation was requested during startup`,
      );
      const subprocess = getSubprocess();
      clearDeferredResumePromptRetryTimer();
      await unsubscribeHarness();
      logger.info('[runTask] Stopping sandbox server before task activation');
      await sandboxServer.close();
      harnessManager.dispose();
      harness.dispose?.();

      if (subprocess) {
        await awaitSubprocess({
          subprocess,
          controller: taskCancellation.abortController,
          logger,
        });
      } else {
        taskCancellation.abortController.abort();
      }

      return {
        status: RunStatus.Canceled,
        error: 'Task aborted',
      };
    } else if (harnessSessionId) {
      const existingResult =
        taskRun.result &&
        typeof taskRun.result === 'object' &&
        !Array.isArray(taskRun.result)
          ? (taskRun.result as Record<string, unknown>)
          : {};

      const nextResult = {
        ...existingResult,
        runtimeTaskId: harnessSessionId,
      };
      await sdk.taskRuns.update({ id: taskRun.id, result: nextResult });
      taskRun.result = nextResult;
      harnessManager.resumeTask(harnessSessionId);
      await stampRuntimeTaskStartedAt();
      pollingState.sessionId = harnessSessionId;
      pollingState.phase = 'waiting_for_prompt';

      try {
        await callbacks.onStart?.(taskRun, harnessSessionId, context);
      } catch (error) {
        logger.warn(
          `[runTask] Resume onStart callback failed for task run ${taskRun.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      const resumePayload =
        taskRun.payloadKind === TaskPayloadKind.SnapshotResume &&
        taskRun.payload &&
        typeof taskRun.payload === 'object'
          ? (taskRun.payload as Record<string, unknown>)
          : null;
      const deferredResumePrompt =
        typeof resumePayload?.resumePrompt === 'string'
          ? resumePayload.resumePrompt.trim()
          : '';
      const deferredResumePromptSource =
        typeof resumePayload?.resumePromptSource === 'string'
          ? resumePayload.resumePromptSource
          : undefined;
      const deferredResumePromptClientMessageId =
        typeof resumePayload?.resumePromptClientMessageId === 'string'
          ? resumePayload.resumePromptClientMessageId
          : undefined;
      const deferredResumePromptUserId =
        typeof resumePayload?.resumePromptUserId === 'string'
          ? resumePayload.resumePromptUserId
          : undefined;
      const deferredResumePromptImages = Array.isArray(
        resumePayload?.resumePromptImages,
      )
        ? resumePayload.resumePromptImages.filter(
            (image): image is string => typeof image === 'string',
          )
        : undefined;

      if (deferredResumePrompt.length > 0) {
        await deliverDeferredResumePrompt({
          prompt: deferredResumePrompt,
          ...(deferredResumePromptImages?.length
            ? { images: deferredResumePromptImages }
            : {}),
          source: deferredResumePromptSource,
          clientMessageId: deferredResumePromptClientMessageId,
          userId: deferredResumePromptUserId,
        });
      }

      await deliverQueuedSnapshotResumeSlackMessages(
        getQueuedSnapshotResumeSlackMessages(resumePayload),
      );
      await deliverQueuedSnapshotResumeCommunicationMessages(
        getQueuedSnapshotResumeCommunicationMessages(resumePayload),
      );
      await deliverQueuedSnapshotResumeLinearMessages(
        getQueuedSnapshotResumeLinearMessages(resumePayload),
      );
    } else if (hasInitialPrompt || hasInitialImages) {
      harnessManager.startNewTask({
        prompt: initialPrompt,
        images,
        ...(initialWorkflowPhase
          ? { workflowPhase: initialWorkflowPhase }
          : {}),
        visibleInTranscript: false,
      });
    } else {
      harnessManager.initializeWithoutPrompt();
    }

    startPolling({
      taskRun,
      sourceControlTokenExpiresAt: sourceControlToken?.expiresAt,
      task,
      state: pollingState,
      logger,
      workingDirectory: workspacePath,
      cancelTask: () => taskCancellation.abort('polling-cancel-requested'),
      sendPrompt,
      slackReplySatisfactionStateFile:
        mcpTaskEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE,
      answerUserInputRequest,
      prepareActorScopedTurn,
      getVisibleQueuedPromptCount: () =>
        harness.getQueuedMessages?.().length ?? 0,
      drainTaskFollowUps,
    });

    const finalTaskState = await harnessManager.waitForShutdown();
    clearDeferredResumePromptRetryTimer();
    await stopPolling(pollingState);
    await unsubscribeHarness();

    logger.info('[runTask] Stopping sandbox server');
    await sandboxServer.close();
    harnessManager.dispose();

    const finalState: RunTaskState = { ...pollingState, ...finalTaskState };
    const resolvedResult = resolveStatus(finalState);

    const skipSleepAfterTerminalCancel = Boolean(finalState.cancelTriggeredAt);
    const skipSleepWithoutRetentionDeadline =
      resolvedResult.status === RunStatus.Failed &&
      harnessManager.getSleepAt() == null;
    if (skipSleepAfterTerminalCancel) {
      logger.info(
        `[runTask] Skipping external sleep handoff after terminal cancel for task run ${taskRun.id}`,
      );
    }
    if (skipSleepWithoutRetentionDeadline && !skipSleepAfterTerminalCancel) {
      logger.info(
        `[runTask] Skipping external sleep handoff without a retention deadline for task run ${taskRun.id}`,
      );
    }

    let sleepActionTriggered = false;
    let sleepActionCompleted = false;

    if (
      !skipExternalSleepAction &&
      !skipSleepAfterTerminalCancel &&
      !skipSleepWithoutRetentionDeadline
    ) {
      await scrubSandboxSecretsBeforeSnapshot(logger, { homeDir, runtimeEnv });

      ({ claimed: sleepActionTriggered, completed: sleepActionCompleted } =
        await waitForExternalSleepAction({
          taskRun,
          logger,
        }));
    }

    if (
      sleepActionTriggered &&
      (taskRun.payloadKind === TaskPayloadKind.LinearAgentSession ||
        (taskRun.payloadKind === TaskPayloadKind.SnapshotResume &&
          !!(
            task?.linearSessionId ??
            getLinearSessionIdFromResumePayload(taskRun.payload)
          )))
    ) {
      try {
        const result = await sdk.linearSessions.drainLinearMessages({
          runId: taskRun.id,
        });

        if (result.resumed) {
          logger.info(
            `[runTask] Created resume task run ${result.runId} for ${result.messageCount} pending Linear message(s) drained from job ${taskRun.id}`,
          );
        } else {
          logger.info(
            `[runTask] Linear drain check: ${result.reason} (job ${taskRun.id})`,
          );
        }
      } catch (error) {
        logger.warn(
          `[runTask] Failed to drain Linear messages for job ${taskRun.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (
      sleepActionTriggered &&
      (task?.slackThreadTs ||
        task?.slackChannelId ||
        getSlackThreadTsFromTaskPayload(taskRun.payload) ||
        getSlackChannelFromTaskPayload(taskRun.payload))
    ) {
      try {
        const result = await sdk.slackInstallations.drainSlackMessages({
          runId: taskRun.id,
        });

        if (result.resumed) {
          logger.info(
            `[runTask] Created resume task run ${result.runId} for ${result.messageCount} pending Slack message(s) drained from job ${taskRun.id}`,
          );
        } else {
          logger.info(
            `[runTask] Slack drain check: ${result.reason} (job ${taskRun.id})`,
          );
        }
      } catch (error) {
        logger.warn(
          `[runTask] Failed to drain Slack messages for job ${taskRun.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const subprocess = getSubprocess();
    if (subprocess) {
      await awaitSubprocess({
        subprocess,
        controller: taskCancellation.abortController,
        logger,
      });
    } else {
      taskCancellation.abortController.abort();
    }
    return sleepActionCompleted
      ? { status: RunStatus.Completed }
      : resolvedResult;
  } finally {
    activeWorkerCrashContext = null;
    await closeJudgementProxy?.();
    await closeJevgrepProxy?.();
  }
};

function syncPollingState(
  harnessManager: HarnessManager,
  pollingState: RunTaskState,
  persistRuntimeState: RuntimeStatePersister,
): void {
  harnessManager.on('stateChange', (phase, state) => {
    const previousConnectionState = pollingState.isConnected;
    pollingState.phase = phase;
    pollingState.isConnected = harnessManager.getStatus().isConnected;
    pollingState.sessionId = state.sessionId;
    pollingState.cancelTriggeredAt = state.cancelTriggeredAt;
    pollingState.lastMessageAt = state.lastMessageAt;
    pollingState.taskFinishedAt = state.taskFinishedAt;
    pollingState.taskAbortedAt = state.taskAbortedAt;
    const sleepAt = harnessManager.getSleepAt();

    persistRuntimeState({
      taskPhase: phase,
      sleepAt,
      reason: 'harness_state_change',
      isConnected: pollingState.isConnected,
      runtimeTaskId: state.sessionId,
      cancelTriggeredAt: state.cancelTriggeredAt,
      lastMessageAt: state.lastMessageAt,
      taskFinishedAt: state.taskFinishedAt,
      taskAbortedAt: state.taskAbortedAt,
      clientDisconnectedAt: state.clientDisconnectedAt,
      lastErrorMessage: state.lastErrorMessage,
    }).catch((err) => {
      console.warn(
        `[syncPollingState] Failed to update task runtime state: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    if (
      previousConnectionState !== undefined &&
      previousConnectionState !== pollingState.isConnected
    ) {
      const connectionState = pollingState.isConnected
        ? 'connected'
        : 'disconnected';

      persistRuntimeState
        .recordConnectionTransition({
          connectionState,
          phase,
          sleepAt,
          runtimeTaskId: state.sessionId,
          cancelTriggeredAt: state.cancelTriggeredAt,
          lastMessageAt: state.lastMessageAt,
          taskFinishedAt: state.taskFinishedAt,
          taskAbortedAt: state.taskAbortedAt,
          clientDisconnectedAt: state.clientDisconnectedAt,
          lastErrorMessage: state.lastErrorMessage,
        })
        .catch((err) => {
          console.warn(
            `[syncPollingState] Failed to record harness ${connectionState} event: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
    }
  });
}

type RuntimeStatePersister = ((values: {
  taskPhase: string | null;
  sleepAt: number | null;
  reason: string;
  isConnected?: boolean;
  runtimeTaskId?: string;
  cancelTriggeredAt?: number;
  lastMessageAt?: number;
  taskFinishedAt?: number;
  taskAbortedAt?: number;
  clientDisconnectedAt?: number;
  lastErrorMessage?: string;
}) => Promise<void>) & {
  flush: () => Promise<void>;
  recordConnectionTransition: (values: {
    connectionState: 'connected' | 'disconnected';
    phase: string | null;
    sleepAt: number | null;
    runtimeTaskId?: string;
    cancelTriggeredAt?: number;
    lastMessageAt?: number;
    taskFinishedAt?: number;
    taskAbortedAt?: number;
    clientDisconnectedAt?: number;
    lastErrorMessage?: string;
  }) => Promise<void>;
};

function createRuntimeStatePersister(
  runId: number,
  recordWorkerRuntimeEvent: ReturnType<typeof createWorkerRuntimeEventRecorder>,
): RuntimeStatePersister {
  let pendingWrite = Promise.resolve();
  let pendingEventWrite = Promise.resolve();

  const enqueueEvent = (
    input: Parameters<typeof recordWorkerRuntimeEvent>[0],
  ) => {
    const runEvent = () => recordWorkerRuntimeEvent(input);
    const nextEventWrite = pendingEventWrite.then(runEvent, runEvent);
    pendingEventWrite = nextEventWrite.catch(() => {});
    return nextEventWrite;
  };

  const persist = (values: {
    taskPhase: string | null;
    sleepAt: number | null;
    reason: string;
    isConnected?: boolean;
    runtimeTaskId?: string;
    cancelTriggeredAt?: number;
    lastMessageAt?: number;
    taskFinishedAt?: number;
    taskAbortedAt?: number;
    clientDisconnectedAt?: number;
    lastErrorMessage?: string;
  }) => {
    const runWrite = async () => {
      const result = await sdk.taskRuns.updateRuntimeState({
        id: runId,
        taskPhase: values.taskPhase,
        sleepAt: values.sleepAt == null ? null : new Date(values.sleepAt),
      });

      if (!result.updated) {
        return;
      }

      void enqueueEvent({
        eventType: 'decision',
        message: `Persisted runtime state for task run #${runId}.`,
        details: buildWorkerRuntimeStateDetails(values),
      });
    };

    const nextWrite = pendingWrite.then(runWrite, runWrite);
    pendingWrite = nextWrite.catch(() => {});
    return nextWrite;
  };

  persist.flush = () => pendingWrite;
  persist.recordConnectionTransition = async (values: {
    connectionState: 'connected' | 'disconnected';
    phase: string | null;
    sleepAt: number | null;
    runtimeTaskId?: string;
    cancelTriggeredAt?: number;
    lastMessageAt?: number;
    taskFinishedAt?: number;
    taskAbortedAt?: number;
    clientDisconnectedAt?: number;
    lastErrorMessage?: string;
  }) => {
    await enqueueEvent({
      eventType: 'decision',
      message: `Harness ${values.connectionState} for task run #${runId}.`,
      details: buildWorkerRuntimeStateDetails({
        reason: `harness_${values.connectionState}`,
        taskPhase: values.phase,
        sleepAt: values.sleepAt,
        isConnected: values.connectionState === 'connected',
        runtimeTaskId: values.runtimeTaskId,
        cancelTriggeredAt: values.cancelTriggeredAt,
        lastMessageAt: values.lastMessageAt,
        taskFinishedAt: values.taskFinishedAt,
        taskAbortedAt: values.taskAbortedAt,
        clientDisconnectedAt: values.clientDisconnectedAt,
        lastErrorMessage: values.lastErrorMessage,
      }),
    });
  };

  return persist;
}
