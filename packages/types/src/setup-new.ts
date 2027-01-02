import type { CommunicationProvider } from './communication';
import type { ComputeProvider } from './compute-providers';
import type { SetupModelProviderId } from './model-provider-config';
import {
  isSetupAuthProviderId,
  type SetupAuthProviderId,
} from './setup-auth-config';
import type { SourceControlProvider } from './source-control';

export const WAITING_FOR_SANDBOX_PROVIDER_TASK_PHASE =
  'waiting_for_sandbox_provider' as const;

export type SetupNewComputeProvisioningState = {
  status: 'building' | 'succeeded' | 'failed';
  runtimeSchemaVersion: number;
  imageRef: string;
  templateRef: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export const SETUP_COMPUTE_PROVISIONING_STALE_MS = 20 * 60_000;

export function isSetupNewComputeProvisioningStale(
  state: SetupNewComputeProvisioningState | null | undefined,
  now: number = Date.now(),
): boolean {
  return (
    state?.status === 'building' &&
    now - Date.parse(state.startedAt) > SETUP_COMPUTE_PROVISIONING_STALE_MS
  );
}

export function presentSetupNewComputeProvisioning(
  state: SetupNewComputeProvisioningState | null | undefined,
  now: number = Date.now(),
): SetupNewComputeProvisioningState | null {
  if (!state) {
    return null;
  }

  if (isSetupNewComputeProvisioningStale(state, now)) {
    return {
      ...state,
      status: 'failed',
      error:
        'Provisioning did not finish in time. It may have been interrupted by a restart — retry to start a new run.',
    };
  }

  return state;
}

export const SETUP_COMPUTE_PROVISIONING_STATE_FIELDS = {
  e2b: 'e2bTemplateBuild',
  daytona: 'daytonaSnapshotBuild',
  blaxel: 'blaxelImageBuild',
  azure: 'azureDiskImageBuild',
} as const satisfies Partial<Record<ComputeProvider, keyof SetupNewState>>;

export type AutomationRecommendation = {
  id: string;
  candidateId: string;
  rank: number;
  score: number;
  explanation: string;
  enabled: boolean;
  lastRunTaskId: string | null;
  automationId: string | null;
  applied?: boolean;
  initialRunClaimedAt?: string | null;
  initialRunDispatchAttemptedAt?: string | null;
  initialRunTerminalAt?: string | null;
};

export type AutomationRecommendationApplicationState =
  | 'pending'
  | 'applied'
  | 'skipped';

export type AutomationRecommendationBatch = {
  version: 1;
  inputFingerprint: string;
  catalogVersion: number;
  status: 'pending' | 'ready' | 'failed';
  startedAt: string;
  completedAt: string | null;
  partial: boolean;
  errorCode: string | null;
  recommendations: AutomationRecommendation[];
  dismissed: boolean;
  applicationState?: AutomationRecommendationApplicationState;
};

export type SetupProvisionableComputeProvider =
  keyof typeof SETUP_COMPUTE_PROVISIONING_STATE_FIELDS;

export const SETUP_STARTER_TASK_IDS = [
  'speed-up-ci',
  'security-scan',
  'fix-test-flakes',
  'address-todos',
  'update-dependencies',
] as const;

export type SetupStarterTaskId = (typeof SETUP_STARTER_TASK_IDS)[number];

export const SETUP_SESSION_WORKFLOW_VERSION = 1 as const;

export function isSetupStarterTaskId(
  value: unknown,
): value is SetupStarterTaskId {
  return (
    typeof value === 'string' &&
    (SETUP_STARTER_TASK_IDS as readonly string[]).includes(value)
  );
}

export type SetupNewSetupSession = {
  workflowVersion: number;
  integrationDiscoveryCompletedAt?: string | null;
  sourceControlSkippedAt?: string | null;
  sessionId: string;
  startedAt: string;
  starterTaskSelection: {
    requestId: string;
    taskIds: SetupStarterTaskId[];
    selectedAt: string;
  } | null;
};

export function createSetupNewSetupSession(input: {
  sessionId: string;
  startedAt?: string;
}): SetupNewSetupSession {
  return {
    workflowVersion: SETUP_SESSION_WORKFLOW_VERSION,
    sessionId: input.sessionId,
    startedAt: input.startedAt ?? new Date().toISOString(),
    starterTaskSelection: null,
    integrationDiscoveryCompletedAt: null,
    sourceControlSkippedAt: null,
  };
}

export function normalizeSetupNewSetupSession(
  value: unknown,
): SetupNewSetupSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const sessionId = asNonEmptyString(record.sessionId);
  const startedAt = asIsoTimestamp(record.startedAt);
  if (!sessionId || !startedAt) {
    return null;
  }

  let starterTaskSelection: SetupNewSetupSession['starterTaskSelection'] = null;
  if (
    record.starterTaskSelection &&
    typeof record.starterTaskSelection === 'object' &&
    !Array.isArray(record.starterTaskSelection)
  ) {
    const selection = record.starterTaskSelection as Record<string, unknown>;
    const requestId = asNonEmptyString(selection.requestId);
    const selectedAt = asIsoTimestamp(selection.selectedAt);
    const persistedTaskIds = Array.isArray(selection.taskIds)
      ? selection.taskIds
      : null;
    const taskIds = persistedTaskIds
      ? [...new Set(persistedTaskIds.filter(isSetupStarterTaskId))]
      : [];
    if (
      requestId &&
      selectedAt &&
      persistedTaskIds &&
      (persistedTaskIds.length === 0 || taskIds.length > 0)
    ) {
      starterTaskSelection = { requestId, taskIds, selectedAt };
    }
  }

  return {
    workflowVersion:
      typeof record.workflowVersion === 'number' &&
      Number.isSafeInteger(record.workflowVersion) &&
      record.workflowVersion > 0
        ? record.workflowVersion
        : SETUP_SESSION_WORKFLOW_VERSION,
    sessionId,
    startedAt,
    starterTaskSelection,
    ...(record.integrationDiscoveryCompletedAt === null
      ? { integrationDiscoveryCompletedAt: null }
      : asIsoTimestamp(record.integrationDiscoveryCompletedAt)
        ? {
            integrationDiscoveryCompletedAt: asIsoTimestamp(
              record.integrationDiscoveryCompletedAt,
            ),
          }
        : {}),
    ...(record.sourceControlSkippedAt === null
      ? { sourceControlSkippedAt: null }
      : asIsoTimestamp(record.sourceControlSkippedAt)
        ? {
            sourceControlSkippedAt: asIsoTimestamp(
              record.sourceControlSkippedAt,
            ),
          }
        : {}),
  };
}

export const SETUP_MODES = ['guided', 'manual', 'finished'] as const;

export type SetupMode = (typeof SETUP_MODES)[number];

export type SetupModeChoice = {
  mode: SetupMode;
  chosenAt: string;
  setupSessionId: string | null;
};

export function normalizeSetupModeChoice(
  value: unknown,
): SetupModeChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const mode = SETUP_MODES.find((candidate) => candidate === record.mode);
  const chosenAt = asIsoTimestamp(record.chosenAt);
  if (!mode || !chosenAt) {
    return null;
  }

  return {
    mode,
    chosenAt,
    setupSessionId: asNonEmptyString(record.setupSessionId),
  };
}

export type SetupProgressMode = 'choice' | 'guided' | 'manual' | 'completed';

export function resolveSetupProgressMode(input: {
  setupCompleted: boolean;
  choice: Pick<SetupModeChoice, 'mode'> | null;
  hasLiveSetupSession: boolean;
}): SetupProgressMode {
  if (input.setupCompleted) {
    return 'completed';
  }
  if (input.choice?.mode === 'manual') {
    return 'manual';
  }
  return input.hasLiveSetupSession ? 'guided' : 'choice';
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asIsoTimestamp(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

export const isSetupProvisionableComputeProvider = (
  provider: ComputeProvider,
): provider is SetupProvisionableComputeProvider =>
  provider in SETUP_COMPUTE_PROVISIONING_STATE_FIELDS;

export function getSetupNewComputeProvisioningState(
  state: SetupNewState,
  provider: SetupProvisionableComputeProvider,
): SetupNewComputeProvisioningState | null {
  return state[SETUP_COMPUTE_PROVISIONING_STATE_FIELDS[provider]];
}

export type SetupNewState = {
  version: 1;
  authProvider: SetupAuthProviderId | null;
  modelProvider: SetupModelProviderId | null;
  computeProvider: ComputeProvider | null;
  sourceControlProvider: SourceControlProvider | null;
  selectedRepositoryIds: string[];
  setupGuidance: string | null;
  selectedModelId: string | null;
  onboardingTaskId: string | null;
  onboardingTaskStartedAt: string | null;
  slackTeamId: string | null;
  slackChannel: string | null;
  slackThreadTs: string | null;
  chatHandoffProvider: CommunicationProvider | null;
  chatHandoffChannelId: string | null;
  chatHandoffThreadId: string | null;
  chatHandoffServiceUrl: string | null;
  suggestionTaskId: string | null;
  suggestionTaskStartedAt: string | null;
  suggestionGenerationTriggeredAt: string | null;
  e2bTemplateBuild: SetupNewComputeProvisioningState | null;
  daytonaSnapshotBuild: SetupNewComputeProvisioningState | null;
  blaxelImageBuild: SetupNewComputeProvisioningState | null;
  azureDiskImageBuild: SetupNewComputeProvisioningState | null;
  lastInteractedByUserId: string | null;
  automationRecommendations: AutomationRecommendationBatch | null;
  setupSession: SetupNewSetupSession | null;
  trialInferenceKeyImportedAt: string | null;
};

export function createEmptySetupNewState(): SetupNewState {
  return {
    version: 1,
    authProvider: null,
    modelProvider: null,
    computeProvider: null,
    sourceControlProvider: null,
    selectedRepositoryIds: [],
    setupGuidance: null,
    selectedModelId: null,
    onboardingTaskId: null,
    onboardingTaskStartedAt: null,
    slackTeamId: null,
    slackChannel: null,
    slackThreadTs: null,
    chatHandoffProvider: null,
    chatHandoffChannelId: null,
    chatHandoffThreadId: null,
    chatHandoffServiceUrl: null,
    suggestionTaskId: null,
    suggestionTaskStartedAt: null,
    suggestionGenerationTriggeredAt: null,
    e2bTemplateBuild: null,
    daytonaSnapshotBuild: null,
    blaxelImageBuild: null,
    azureDiskImageBuild: null,
    lastInteractedByUserId: null,
    automationRecommendations: null,
    setupSession: null,
    trialInferenceKeyImportedAt: null,
  };
}

export function hasSetupChatHandoffDestination(
  state: Pick<SetupNewState, 'slackChannel' | 'chatHandoffChannelId'>,
): boolean {
  return Boolean(state.slackChannel || state.chatHandoffChannelId);
}

export function normalizeSetupNewState(
  state: Partial<SetupNewState> | null | undefined,
): SetupNewState {
  const emptyState = createEmptySetupNewState();

  const normalizedState = Object.fromEntries(
    (Object.keys(emptyState) as Array<keyof SetupNewState>).map((key) => [
      key,
      state?.[key] ?? emptyState[key],
    ]),
  ) as SetupNewState;

  return {
    ...normalizedState,
    authProvider: isSetupAuthProviderId(normalizedState.authProvider)
      ? normalizedState.authProvider
      : null,
    setupSession: normalizeSetupNewSetupSession(state?.setupSession),
  };
}
