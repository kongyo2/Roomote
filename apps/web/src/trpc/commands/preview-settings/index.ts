import { Env } from '@/lib/server';
import { requireTaskAccess } from '@/lib/server/custom-automation-task-access';
import type { UserAuthSuccess } from '@/types';
import { enqueueTask } from '@roomote/cloud-agents/server';
import {
  and,
  db,
  environments,
  eq,
  isNull,
  resolveEffectivePreviewRuntimeConfig,
  taskRuns,
  withEnvironmentVerificationRetryLock,
} from '@roomote/db/server';
import {
  ALL_REPOSITORIES,
  analyzePreviewRuntimeConfig,
  appendEnvironmentDefinitionGuidance,
  buildExamplePreviewHostname,
  deriveRoomotePreviewDomain,
  ENVIRONMENT_PREVIEW_SETUP_CHANGE_REQUEST,
  hasConfiguredPreviewPorts,
  INTERNAL_PORTS,
  isLocalPreviewDomain,
  PREVIEW_DOMAIN_ENV_VAR,
  PREVIEW_PROXY_BASE_URL_ENV_VAR,
  isTaskExecutingTurn,
  TaskPayloadKind,
  type EnvironmentConfig,
  type PreviewRuntimeConfigFields,
  type RunStatus,
} from '@roomote/types';

import {
  buildEnvironmentPreviewRepairPrompt,
  buildUpdateEnvironmentDefinitionPrompt,
} from '@/lib/environment-definition';

import { getActiveEnvironmentAgentTask } from '../environments';
import { upsertDeploymentEnvironmentVariables } from '../environment-variables';

function assertAdmin(auth: UserAuthSuccess) {
  if (!auth.isAdmin) {
    throw new Error('Unauthorized');
  }
}

type RuntimePreviewValidation = {
  status: 'pass' | 'fail';
  reason:
    | 'config_ready'
    | 'missing_runtime_config'
    | 'validation_failed'
    | 'probe_failed';
  summary: string;
  details: string[];
  checkedHostname: string | null;
};

export type PreviewSettingsStatus =
  | 'missing_runtime_config'
  | 'ready'
  | 'validation_failed';

export interface PreviewSettingsSnapshot {
  runtime: {
    status: PreviewSettingsStatus;
    statusLabel: string;
    ready: boolean;
  };
  persistedConfig: {
    previewProxyBaseUrl: string;
    roomotePreviewDomain: string | null;
  };
  effectiveConfig: {
    previewProxyBaseUrl: string | null;
    previewProxyHostname: string | null;
    previewDomains: string[];
    roomotePreviewDomain: string | null;
    primaryPreviewDomain: string | null;
    exampleHostname: string | null;
    validation: RuntimePreviewValidation;
  };
  overrideState: {
    hasOverrides: boolean;
    overriddenFields: Array<
      | 'previewProxyBaseUrl'
      | 'previewProxySubdomainSuffix'
      | 'previewDomains'
      | 'roomotePreviewDomain'
    >;
  };
  configSource: {
    previewOrigin: 'env' | 'deployment' | 'default' | 'missing';
    previewOriginManagedByEnv: boolean;
  };
}

const REMOTE_PREVIEW_UI_MOCK_ENV_VAR = 'MOCK_LIVE_PREVIEWS_REMOTE_DOMAIN';

function isPreviewRuntimeUiMockActive(): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    Boolean(process.env[REMOTE_PREVIEW_UI_MOCK_ENV_VAR]?.trim())
  );
}

export function applyPreviewRuntimeUiMock(
  runtime: PreviewSettingsSnapshot['effectiveConfig'],
): PreviewSettingsSnapshot['effectiveConfig'] {
  if (process.env.NODE_ENV === 'production') {
    return runtime;
  }

  const mockDomain = process.env[REMOTE_PREVIEW_UI_MOCK_ENV_VAR]?.trim();

  if (!mockDomain) {
    return runtime;
  }

  return {
    ...runtime,
    previewProxyBaseUrl: `https://${mockDomain}`,
    previewProxyHostname: mockDomain,
    previewDomains: [mockDomain],
    roomotePreviewDomain: mockDomain,
    primaryPreviewDomain: mockDomain,
    exampleHostname: buildExamplePreviewHostname(mockDomain),
    validation: {
      status: 'pass',
      reason: 'config_ready',
      summary: `Using mocked preview domain ${mockDomain} for local UI development.`,
      details: [],
      checkedHostname: null,
    },
  };
}

const PROBE_TASK_ID = '0000000000000';

async function probePreviewHostname(
  previewProxyBaseUrl: string,
  hostname: string,
  subdomainSuffix: string | null,
): Promise<RuntimePreviewValidation> {
  const probeUrl = new URL(previewProxyBaseUrl);
  const probeLabel = subdomainSuffix
    ? `${PROBE_TASK_ID}-preview-check-${subdomainSuffix}`
    : `${PROBE_TASK_ID}-preview-check`;
  probeUrl.hostname = `${probeLabel}.${hostname}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const response = await fetch(probeUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (response.status === 400) {
      return {
        status: 'pass',
        reason: 'config_ready',
        summary: 'Wildcard preview host responded.',
        details: [],
        checkedHostname: probeUrl.host,
      };
    }

    return {
      status: 'pass',
      reason: 'config_ready',
      summary: 'Wildcard preview host responded.',
      details: [`Probe returned HTTP ${response.status} for ${probeUrl.host}.`],
      checkedHostname: probeUrl.host,
    };
  } catch (error) {
    clearTimeout(timeout);

    const message =
      error instanceof Error ? error.message : 'Unknown probe failure';

    return {
      status: 'fail',
      reason: 'probe_failed',
      summary: 'Wildcard preview host did not respond.',
      details: [message],
      checkedHostname: probeUrl.host,
    };
  }
}

async function validateRuntimePreviewConfig(): Promise<
  PreviewSettingsSnapshot['effectiveConfig']
> {
  const resolvedConfig = await resolveEffectivePreviewRuntimeConfig({
    runtimeEnv: process.env,
    defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
    defaultPreviewDomains: Env.PREVIEW_DOMAINS,
  });
  const analysis = resolvedConfig.analysis;

  let validation: RuntimePreviewValidation;

  if (!analysis.isReady) {
    validation = {
      status: 'fail',
      reason:
        analysis.status === 'missing_runtime_config'
          ? 'missing_runtime_config'
          : 'validation_failed',
      summary:
        analysis.status === 'missing_runtime_config'
          ? 'Preview runtime config is incomplete.'
          : 'Preview runtime config failed validation.',
      details: analysis.issues.map((issue) => issue.message),
      checkedHostname: null,
    };
  } else if (
    !analysis.primaryPreviewDomain ||
    !analysis.previewProxyBaseUrl ||
    isLocalPreviewDomain(analysis.primaryPreviewDomain)
  ) {
    validation = {
      status: 'pass',
      reason: 'config_ready',
      summary: 'Config is valid and checked',
      details: [],
      checkedHostname: null,
    };
  } else {
    validation = await probePreviewHostname(
      analysis.previewProxyBaseUrl,
      analysis.primaryPreviewDomain,
      resolvedConfig.effective.previewProxySubdomainSuffix ?? null,
    );
  }

  return applyPreviewRuntimeUiMock({
    previewProxyBaseUrl: resolvedConfig.effective.previewProxyBaseUrl,
    previewProxyHostname: analysis.previewProxyHostname,
    previewDomains: analysis.previewDomains,
    roomotePreviewDomain: resolvedConfig.effective.roomotePreviewDomain,
    primaryPreviewDomain: analysis.primaryPreviewDomain,
    exampleHostname: analysis.primaryPreviewDomain
      ? buildExamplePreviewHostname(
          analysis.primaryPreviewDomain,
          resolvedConfig.effective.previewProxySubdomainSuffix,
        )
      : null,
    validation,
  });
}

function buildRuntimeStatus(validation: RuntimePreviewValidation): {
  status: PreviewSettingsStatus;
  statusLabel: string;
} {
  if (validation.status === 'pass') {
    return { status: 'ready', statusLabel: 'Ready' };
  }

  return validation.reason === 'missing_runtime_config'
    ? {
        status: 'missing_runtime_config',
        statusLabel: 'Missing runtime config',
      }
    : { status: 'validation_failed', statusLabel: 'Validation failed' };
}

export async function getPreviewSettingsCommand(
  auth: UserAuthSuccess,
): Promise<PreviewSettingsSnapshot> {
  assertAdmin(auth);

  const [resolvedConfig, effectiveConfig] = await Promise.all([
    resolveEffectivePreviewRuntimeConfig({
      runtimeEnv: process.env,
      defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
      defaultPreviewDomains: Env.PREVIEW_DOMAINS,
    }),
    validateRuntimePreviewConfig(),
  ]);

  const runtimeStatus = buildRuntimeStatus(effectiveConfig.validation);

  return {
    runtime: {
      status: runtimeStatus.status,
      statusLabel: runtimeStatus.statusLabel,
      ready: effectiveConfig.validation.status === 'pass',
    },
    persistedConfig: {
      previewProxyBaseUrl: resolvedConfig.persisted.previewProxyBaseUrl ?? '',
      roomotePreviewDomain: resolvedConfig.persisted.roomotePreviewDomain,
    },
    effectiveConfig,
    overrideState: resolvedConfig.overrideState,
    configSource: {
      previewOrigin:
        resolvedConfig.sourceState.previewProxyBaseUrlSource === 'runtime_env'
          ? 'env'
          : resolvedConfig.sourceState.previewProxyBaseUrlSource === 'persisted'
            ? 'deployment'
            : resolvedConfig.sourceState.previewProxyBaseUrlSource,
      previewOriginManagedByEnv:
        resolvedConfig.sourceState.previewProxyBaseUrlManagedByRuntimeEnv,
    },
  };
}

type PreviewRuntimeConfigFieldErrors = Partial<
  Record<'previewProxyBaseUrl', string>
>;

function mapPreviewRuntimeFieldErrors(
  analysis: ReturnType<typeof analyzePreviewRuntimeConfig>,
  input: { previewProxyBaseUrl: string },
): PreviewRuntimeConfigFieldErrors {
  const fieldErrors: PreviewRuntimeConfigFieldErrors = {};

  if (input.previewProxyBaseUrl) {
    try {
      const url = new URL(input.previewProxyBaseUrl);

      if (
        url.pathname !== '/' ||
        url.search.length > 0 ||
        url.hash.length > 0
      ) {
        fieldErrors.previewProxyBaseUrl =
          'Preview origin must be only scheme, hostname, and optional port.';
        return fieldErrors;
      }
    } catch {
      // The analyzer reports invalid URLs below.
    }
  }

  for (const issue of analysis.issues) {
    if (
      issue.code === 'missing_base_url' ||
      issue.code === 'invalid_base_url'
    ) {
      fieldErrors.previewProxyBaseUrl ??= issue.message;
      continue;
    }
  }

  return fieldErrors;
}

function normalizePersistedRuntimeInput(
  input: Pick<PreviewRuntimeConfigFields, 'previewProxyBaseUrl'>,
) {
  const previewProxyBaseUrl = input.previewProxyBaseUrl?.trim() ?? '';
  const roomotePreviewDomain = deriveRoomotePreviewDomain(previewProxyBaseUrl);
  const analysis = analyzePreviewRuntimeConfig({
    previewProxyBaseUrl,
    previewDomains: roomotePreviewDomain,
    roomotePreviewDomain,
  });

  return {
    previewProxyBaseUrl,
    roomotePreviewDomain,
    analysis,
  };
}

export async function updatePreviewRuntimeConfigCommand(
  auth: UserAuthSuccess,
  input: {
    previewProxyBaseUrl: string;
  },
) {
  assertAdmin(auth);

  if ((process.env.PREVIEW_PROXY_BASE_URL ?? '').trim()) {
    return {
      success: false as const,
      fieldErrors: {
        previewProxyBaseUrl:
          'This value is managed by PREVIEW_PROXY_BASE_URL in the runtime environment and cannot be changed here.',
      },
    };
  }

  const normalized = normalizePersistedRuntimeInput(input);
  const fieldErrors = mapPreviewRuntimeFieldErrors(normalized.analysis, {
    previewProxyBaseUrl: normalized.previewProxyBaseUrl,
  });

  if (Object.keys(fieldErrors).length > 0) {
    return {
      success: false as const,
      fieldErrors,
    };
  }

  await db.transaction(async (tx) => {
    await upsertDeploymentEnvironmentVariables(tx, {
      userId: auth.userId,
      values: [
        {
          name: PREVIEW_PROXY_BASE_URL_ENV_VAR,
          value: normalized.previewProxyBaseUrl,
        },
        {
          name: PREVIEW_DOMAIN_ENV_VAR,
          value: normalized.roomotePreviewDomain!,
        },
        {
          name: 'ROOMOTE_PREVIEW_DOMAIN',
          value: normalized.roomotePreviewDomain!,
        },
      ],
    });
  });

  return {
    success: true as const,
    snapshot: await getPreviewSettingsCommand(auth),
  };
}

export interface TaskPreviewStatus {
  runtimeReady: boolean;
  environment: {
    id: string;
    name: string;
    hasConfiguredPorts: boolean;
    portNames: string[];
  } | null;
  runHasPreviewDomains: boolean;
  setupTask: {
    taskId: string | null;
    status: RunStatus;
    kind: 'preview';
  } | null;
}

async function resolveLatestTaskRunForTask(taskId: string) {
  return db.query.taskRuns.findFirst({
    columns: { payload: true, machineDomains: true },
    where: eq(taskRuns.taskId, taskId),
    orderBy: (table, { desc }) => [desc(table.createdAt)],
  });
}

function getEnvironmentIdFromPayload(payload: unknown): string | null {
  const environmentId = (payload as { environmentId?: unknown } | undefined)
    ?.environmentId;

  return typeof environmentId === 'string' && environmentId.length > 0
    ? environmentId
    : null;
}

function getInFlightPreviewSetupAgent(
  activeAgentTask: Awaited<ReturnType<typeof getActiveEnvironmentAgentTask>>,
): NonNullable<
  Awaited<ReturnType<typeof getActiveEnvironmentAgentTask>>
> | null {
  if (
    !activeAgentTask?.isPreviewSetupTask ||
    !isTaskExecutingTurn(activeAgentTask.status, activeAgentTask.taskPhase)
  ) {
    return null;
  }

  return activeAgentTask;
}

async function isPreviewRuntimeReady(): Promise<boolean> {
  if (isPreviewRuntimeUiMockActive()) {
    return true;
  }

  const resolvedConfig = await resolveEffectivePreviewRuntimeConfig({
    runtimeEnv: process.env,
    defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
    defaultPreviewDomains: Env.PREVIEW_DOMAINS,
  });

  return resolvedConfig.analysis.isReady;
}

async function loadDeploymentEnvironment(environmentId: string) {
  const [environment] = await db
    .select({
      id: environments.id,
      name: environments.name,
      config: environments.config,
    })
    .from(environments)
    .where(and(eq(environments.id, environmentId), isNull(environments.userId)))
    .limit(1);

  return environment
    ? { ...environment, config: environment.config as EnvironmentConfig }
    : null;
}

export async function getTaskPreviewStatusCommand(
  auth: UserAuthSuccess,
  input: { taskId: string },
): Promise<TaskPreviewStatus> {
  await requireTaskAccess(auth, input.taskId);

  const [taskRun, runtimeReady] = await Promise.all([
    resolveLatestTaskRunForTask(input.taskId),
    isPreviewRuntimeReady(),
  ]);

  const environmentId = getEnvironmentIdFromPayload(taskRun?.payload);
  const runHasPreviewDomains = Object.keys(taskRun?.machineDomains ?? {}).some(
    (portName) => !INTERNAL_PORTS.has(portName),
  );

  if (!environmentId) {
    return {
      runtimeReady,
      environment: null,
      runHasPreviewDomains,
      setupTask: null,
    };
  }

  const [environment, activeAgentTask] = await Promise.all([
    loadDeploymentEnvironment(environmentId),
    getActiveEnvironmentAgentTask(db, environmentId),
  ]);

  const previewSetupAgent = getInFlightPreviewSetupAgent(activeAgentTask);

  return {
    runtimeReady,
    environment: environment
      ? {
          id: environment.id,
          name: environment.name,
          hasConfiguredPorts: hasConfiguredPreviewPorts(environment.config),
          portNames: (environment.config.ports ?? []).map((port) => port.name),
        }
      : null,
    runHasPreviewDomains,
    setupTask: previewSetupAgent
      ? {
          taskId: auth.isAdmin ? previewSetupAgent.taskId : null,
          status: previewSetupAgent.status,
          kind: 'preview',
        }
      : null,
  };
}

type PreviewSetupTaskMode = 'configure' | 'repair';

export async function startPreviewSetupTaskCommand(
  auth: UserAuthSuccess,
  input: { taskId: string; mode?: PreviewSetupTaskMode },
): Promise<{ taskId: string; alreadyRunning: boolean }> {
  assertAdmin(auth);

  const mode: PreviewSetupTaskMode = input.mode ?? 'configure';

  const taskRun = await resolveLatestTaskRunForTask(input.taskId);
  const environmentId = getEnvironmentIdFromPayload(taskRun?.payload);

  if (!environmentId) {
    throw new Error(
      'Live preview setup is only available for environment-backed tasks.',
    );
  }

  const environment = await loadDeploymentEnvironment(environmentId);

  if (!environment) {
    throw new Error('Environment not found');
  }

  const repositoryFullNames = environment.config.repositories.map(
    (repository) => repository.repository,
  );

  const prompt =
    mode === 'repair'
      ? buildEnvironmentPreviewRepairPrompt({
          environmentId: environment.id,
          environmentName: environment.name,
          config: environment.config,
        })
      : appendEnvironmentDefinitionGuidance(
          buildUpdateEnvironmentDefinitionPrompt({
            environmentId: environment.id,
            environmentName: environment.name,
            repositoryFullNames,
            config: environment.config,
          }),
          ENVIRONMENT_PREVIEW_SETUP_CHANGE_REQUEST,
          'Requested changes from the user:',
        );

  return withEnvironmentVerificationRetryLock(environment.id, async (tx) => {
    const activeTask = await getActiveEnvironmentAgentTask(tx, environment.id);
    const inFlightPreviewSetup = getInFlightPreviewSetupAgent(activeTask);

    if (inFlightPreviewSetup) {
      return { taskId: inFlightPreviewSetup.taskId, alreadyRunning: true };
    }

    const launchResult = await enqueueTask({
      title:
        mode === 'repair'
          ? `Fix live previews: ${environment.name}`
          : `Set up live previews: ${environment.name}`,
      task: {
        type: TaskPayloadKind.StandardTask,
        payload: {
          repo: ALL_REPOSITORIES,
          environmentId: environment.id,
          environmentDefinitionId: environment.id,
          description: prompt,
          visibleInTranscript: false,
        },
      },
      initiator: { kind: 'user', userId: auth.userId },
      workflow: 'setup_onboarding',
      surface: 'web',
      trigger: 'manual',
    });

    return { taskId: launchResult.taskId, alreadyRunning: false };
  });
}
