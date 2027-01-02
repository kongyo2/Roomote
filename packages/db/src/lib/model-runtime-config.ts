import { eq } from 'drizzle-orm';
import {
  applyImplicitLiteLlmModelPrefix,
  CHATGPT_FAST_MODE_ENV_VAR_NAME,
  CHATGPT_OPENCODE_PROVIDER_ID,
  DEV_LOGIN_INFERENCE_API_KEY_PLACEHOLDER,
  DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES,
  getDefaultTaskModelId,
  getEnabledTaskModels,
  getModelProviderEnvKeyCandidates,
  getOpenAiCompatibleProviderInstance,
  getTaskModelCatalog,
  INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME,
  INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME,
  INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME,
  INFERENCE_GATEWAY_XAI_ENV_VAR_NAME,
  isConfiguredEnvValue,
  isInferenceGatewayCoveredEnvVar,
  isSettingsOnlyProviderEnvVar,
  normalizeDeploymentModelConfig,
  normalizeModelFallbackConfig,
  normalizeOptionalReasoningEffort,
  normalizeTaskModelSettings,
  parseModelProviderEnvKeys,
  ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME,
  ROOMOTE_INFERENCE_PROVIDER_ID,
  resolveSetupModelProviderIdFromModel,
  serializeModelFallbackChain,
  TASK_MODEL_ROLE_DESCRIPTORS,
  TASK_MODEL_ROLES,
  TASK_MODEL_CONTEXT_WINDOWS_ENV_VAR_NAME,
  TASK_MODEL_COSTS_ENV_VAR_NAME,
  XAI_OPENCODE_PROVIDER_ID,
  type ModelFallbackEntry,
  type TaskModelRole,
  type TaskModelOption,
  type CodingModelRoutingRule,
} from '@roomote/types';

import { decryptSecrets } from '../encryption';
import {
  isChatGptSubscriptionFastModeEnabled,
  resolveOpenCodeAuthContent,
} from './chatgpt-subscription';
import { resolveGitHubCopilotOpenCodeAuthContent } from './github-copilot-subscription';
import { getFreshXaiAccessToken } from './xai-subscription';

import { type DatabaseOrTransaction, db } from '../db';
import { deploymentSettings } from '../schema';
import {
  resolveDeploymentEnvVar,
  stringifyDecryptedEnvVarValue,
} from './environment-variables';

const DEFAULT_DEPLOYMENT_ID = 'default';
const DISABLED_MODEL_PROVIDER_ENV_VAR_NAME_SET = new Set<string>(
  DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES,
);

export class DevLoginInferencePlaceholderError extends Error {
  constructor() {
    super(
      'Local development login uses an intentionally invalid inference key. Configure a real inference provider in Settings > Models before running tasks.',
    );
    this.name = 'DevLoginInferencePlaceholderError';
  }
}

function rejectDevLoginInferencePlaceholder(value: string): string {
  if (value === DEV_LOGIN_INFERENCE_API_KEY_PLACEHOLDER) {
    throw new DevLoginInferencePlaceholderError();
  }

  return value;
}

async function loadPersistedDeploymentEnvVars(
  executor: DatabaseOrTransaction = db,
): Promise<Record<string, string>> {
  const encryptedEnvVars = await executor.query.environmentVariables.findMany();
  const decryptedEnvVars = await Promise.all(
    encryptedEnvVars.map(async ({ name, value }) => ({
      name,
      value: await decryptSecrets<string>(value),
    })),
  );

  return decryptedEnvVars
    .filter(
      (envVar): envVar is { name: string; value: string } =>
        envVar.value !== null,
    )
    .reduce(
      (acc, { name, value }) => {
        acc[name] = stringifyDecryptedEnvVarValue(value);
        return acc;
      },
      {} as Record<string, string>,
    );
}

export async function resolveEffectiveDeploymentEnvVars(
  options: {
    deploymentEnvVars?: Record<string, string>;
    executor?: DatabaseOrTransaction;
  } = {},
): Promise<Record<string, string>> {
  if (options.deploymentEnvVars) {
    return options.deploymentEnvVars;
  }

  return loadPersistedDeploymentEnvVars(options.executor ?? db);
}

async function loadPersistedRuntimeModelConfig(
  executor: DatabaseOrTransaction = db,
) {
  const deployment = await executor.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: {
      runtimeModelConfig: true,
      modelFallbackConfig: true,
      taskModelSettings: true,
    },
  });

  return {
    runtimeModelConfig: normalizeDeploymentModelConfig(
      deployment?.runtimeModelConfig,
    ),
    modelFallbackConfig: normalizeModelFallbackConfig(
      deployment?.modelFallbackConfig,
    ),
    catalogModels: getTaskModelCatalog(deployment?.taskModelSettings),
    enabledCatalogModels: getEnabledTaskModels(deployment?.taskModelSettings),
    defaultModelId: getDefaultTaskModelId(deployment?.taskModelSettings),
    codingModelRoutingRules: normalizeTaskModelSettings(
      deployment?.taskModelSettings,
    ).codingModelRoutingRules,
  };
}

export async function getDeploymentTaskModelOptions(
  executor: DatabaseOrTransaction = db,
): Promise<{
  models: TaskModelOption[];
  defaultModelId: string;
  codeReviewModelId: string;
  codingModelRoutingRules: CodingModelRoutingRule[];
}> {
  const {
    runtimeModelConfig,
    enabledCatalogModels,
    defaultModelId,
    codingModelRoutingRules,
  } = await loadPersistedRuntimeModelConfig(executor);
  return {
    models: enabledCatalogModels,
    defaultModelId,
    codeReviewModelId:
      normalizeConfiguredValue(process.env.R_CODE_REVIEW_MODEL) ??
      runtimeModelConfig.roomoteCodeReviewModel ??
      defaultModelId,
    codingModelRoutingRules: codingModelRoutingRules ?? [],
  };
}

function normalizeConfiguredValue(
  value: string | null | undefined,
): string | undefined {
  return isConfiguredEnvValue(value) ? value.trim() : undefined;
}

function normalizeConfiguredReasoningEffort(
  value: string | null | undefined,
): string | undefined {
  return (
    normalizeOptionalReasoningEffort(normalizeConfiguredValue(value)) ??
    undefined
  );
}

function resolveProviderKeyNames({
  runtimeRoomoteModelEnvKeys,
  resolvedRoomoteModels,
}: {
  runtimeRoomoteModelEnvKeys?: string;
  resolvedRoomoteModels: Array<string | undefined>;
}): string[] {
  const configuredProviderKeys = parseModelProviderEnvKeys(
    runtimeRoomoteModelEnvKeys,
  ).filter(
    (envVarName) => !DISABLED_MODEL_PROVIDER_ENV_VAR_NAME_SET.has(envVarName),
  );

  if (configuredProviderKeys.length > 0) {
    return configuredProviderKeys;
  }

  const providerIds = resolvedRoomoteModels.flatMap((model) => {
    const providerId = resolveSetupModelProviderIdFromModel(model);

    return providerId ? [providerId] : [];
  });

  return [
    ...new Set(
      providerIds.flatMap((providerId) =>
        getModelProviderEnvKeyCandidates({ providerId }),
      ),
    ),
  ];
}

export async function resolveModelProviderEnvValue(
  envVarNames: string | readonly string[],
  options: {
    runtimeEnv?: Partial<Record<string, string | undefined>>;
    executor?: DatabaseOrTransaction;
  } = {},
): Promise<string | undefined> {
  const runtimeEnv = options.runtimeEnv ?? process.env;
  const names = typeof envVarNames === 'string' ? [envVarNames] : envVarNames;

  for (const envVarName of names) {
    if (isSettingsOnlyProviderEnvVar(envVarName)) continue;
    const runtimeValue = normalizeConfiguredValue(runtimeEnv[envVarName]);

    if (runtimeValue) {
      return rejectDevLoginInferencePlaceholder(runtimeValue);
    }
  }

  for (const envVarName of names) {
    const persistedValue = await resolveDeploymentEnvVar(
      envVarName,
      options.executor ?? db,
      {},
    );

    const normalizedValue = normalizeConfiguredValue(persistedValue);

    if (normalizedValue) {
      return rejectDevLoginInferencePlaceholder(normalizedValue);
    }
  }

  return undefined;
}

const EXPLICIT_BRAIN_PROVIDER_ENV_VAR_NAMES = [
  'R_BRAIN_OPENROUTER_API_KEY',
  'R_BRAIN_OPENAI_API_KEY',
] as const;

const BRAIN_PROVIDER_CONFIGURED_CACHE_TTL_MS = 30_000;

let brainProviderConfiguredCache: {
  value: boolean;
  expiresAtMs: number;
} | null = null;

export function resetBrainProviderConfiguredCache(): void {
  brainProviderConfiguredCache = null;
}

export async function isBrainProviderConfigured(): Promise<boolean> {
  const cached = brainProviderConfiguredCache;

  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const value = Boolean(
    (
      await resolveModelProviderEnvValue(EXPLICIT_BRAIN_PROVIDER_ENV_VAR_NAMES)
    )?.trim(),
  );

  brainProviderConfiguredCache = {
    value,
    expiresAtMs: Date.now() + BRAIN_PROVIDER_CONFIGURED_CACHE_TTL_MS,
  };

  return value;
}

export type BrainEnabledState = {
  enabled: boolean;
  fromLegacyKey: boolean;
};

let brainEnabledCache: {
  value: BrainEnabledState;
  expiresAtMs: number;
} | null = null;

export function invalidateBrainEnabledCache(): void {
  brainEnabledCache = null;
}

export async function resolveBrainEnabledState(): Promise<BrainEnabledState> {
  const cached = brainEnabledCache;

  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const deployment = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: { brainEnabled: true },
  });
  const stored = deployment?.brainEnabled ?? null;
  const value: BrainEnabledState =
    stored === null
      ? { enabled: await isBrainProviderConfigured(), fromLegacyKey: true }
      : { enabled: stored, fromLegacyKey: false };

  brainEnabledCache = {
    value,
    expiresAtMs: Date.now() + BRAIN_PROVIDER_CONFIGURED_CACHE_TTL_MS,
  };

  return value;
}

export async function isBrainEnabled(): Promise<boolean> {
  return (await resolveBrainEnabledState()).enabled;
}

export async function setBrainEnabled(value: boolean): Promise<void> {
  const now = new Date();

  await db
    .insert(deploymentSettings)
    .values({ id: DEFAULT_DEPLOYMENT_ID, brainEnabled: value, updatedAt: now })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: { brainEnabled: value, updatedAt: now },
    });

  invalidateBrainEnabledCache();
}

type ModelRuntimeEnvOptions = {
  runtimeEnv?: Partial<Record<string, string | undefined>>;
  deploymentEnvVars?: Record<string, string>;
  executor?: DatabaseOrTransaction;
};

export async function resolveEffectiveModelRuntimeEnv(
  options: ModelRuntimeEnvOptions = {},
): Promise<Record<string, string>> {
  return resolveModelRuntimeEnv(options, { inferenceGateway: false });
}

export async function resolveSandboxModelRuntimeEnv(
  options: ModelRuntimeEnvOptions = {},
): Promise<Record<string, string>> {
  return resolveModelRuntimeEnv(options, { inferenceGateway: true });
}

async function resolveModelRuntimeEnv(
  options: ModelRuntimeEnvOptions,
  { inferenceGateway }: { inferenceGateway: boolean },
): Promise<Record<string, string>> {
  const runtimeEnv = options.runtimeEnv ?? process.env;
  const executor = options.executor ?? db;
  const [
    persistedEnvVars,
    {
      runtimeModelConfig,
      modelFallbackConfig,
      catalogModels,
      enabledCatalogModels,
      defaultModelId,
    },
  ] = await Promise.all([
    resolveEffectiveDeploymentEnvVars({
      deploymentEnvVars: options.deploymentEnvVars,
      executor,
    }),
    loadPersistedRuntimeModelConfig(executor),
  ]);
  const persistedRuntimeModelConfig = runtimeModelConfig;
  const runtimeOverrideModelConfig = normalizeDeploymentModelConfig(
    Object.fromEntries(
      TASK_MODEL_ROLES.map((role) => {
        const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
        return [descriptor.modelConfigKey, runtimeEnv[descriptor.modelEnvVar]];
      }),
    ),
  );
  const isLiteLlmConfigured = Boolean(
    normalizeConfiguredValue(runtimeEnv.LITELLM_BASE_URL) ??
    normalizeConfiguredValue(persistedEnvVars.LITELLM_BASE_URL),
  );
  const withLiteLlmPrefix = (modelId: string | undefined): string | undefined =>
    modelId
      ? applyImplicitLiteLlmModelPrefix(modelId, isLiteLlmConfigured)
      : undefined;
  const resolvedModels = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      return [
        role,
        withLiteLlmPrefix(
          runtimeOverrideModelConfig[descriptor.modelConfigKey] ??
            normalizeConfiguredValue(
              persistedRuntimeModelConfig[descriptor.modelConfigKey],
            ) ??
            (descriptor.modelFallback === 'deployment-default'
              ? defaultModelId
              : undefined),
        ),
      ];
    }),
  ) as Record<TaskModelRole, string | undefined>;
  const modelSupportsReasoning = (modelId: string | undefined): boolean => {
    if (!modelId) {
      return false;
    }

    const catalogModel: TaskModelOption | undefined = catalogModels.find(
      (model) => model.id === modelId,
    );

    return catalogModel?.metadata?.supportsReasoning !== false;
  };
  const resolvedReasoningEfforts = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const reasoningModel =
        descriptor.reasoningModelFallback === 'coding'
          ? (resolvedModels[role] ?? resolvedModels.coding)
          : resolvedModels[role];

      return [
        role,
        normalizeConfiguredReasoningEffort(
          runtimeEnv[descriptor.reasoningEnvVar],
        ) ??
          persistedRuntimeModelConfig[descriptor.reasoningConfigKey] ??
          (modelSupportsReasoning(reasoningModel)
            ? descriptor.defaultReasoningEffort
            : undefined),
      ];
    }),
  ) as Record<TaskModelRole, string | undefined>;
  const enabledCatalogModelIds = new Set(
    enabledCatalogModels.map((model) => model.id),
  );
  const resolvedFallbacks = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const { defaultReasoningEffort } = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const fallbacks = modelFallbackConfig.enabled
        ? (modelFallbackConfig.roles[role] ?? [])
        : [];
      return [
        role,
        fallbacks
          .filter(({ modelId }) => enabledCatalogModelIds.has(modelId))
          .map(({ modelId, reasoningEffort }) => ({
            modelId,
            reasoningEffort:
              reasoningEffort ??
              (modelSupportsReasoning(modelId) ? defaultReasoningEffort : null),
          })),
      ];
    }),
  ) as Record<TaskModelRole, ModelFallbackEntry[]>;
  const configuredRoomoteModelEnvKeys =
    normalizeConfiguredValue(runtimeEnv.R_MODEL_ENV_KEYS) ??
    normalizeConfiguredValue(persistedEnvVars.R_MODEL_ENV_KEYS);
  const resolvedRoleModels = [
    ...TASK_MODEL_ROLES.filter(
      (role) =>
        !inferenceGateway || TASK_MODEL_ROLE_DESCRIPTORS[role].includeInSandbox,
    ).map((role) => resolvedModels[role]),
    ...TASK_MODEL_ROLES.filter(
      (role) =>
        !inferenceGateway || TASK_MODEL_ROLE_DESCRIPTORS[role].includeInSandbox,
    ).flatMap((role) => resolvedFallbacks[role].map(({ modelId }) => modelId)),
  ];
  const providerKeyNames = resolveProviderKeyNames({
    runtimeRoomoteModelEnvKeys: configuredRoomoteModelEnvKeys,
    resolvedRoomoteModels: resolvedRoleModels,
  });
  const gatewaySwitchableModelIds = inferenceGateway
    ? enabledCatalogModels.map((model) => model.id)
    : [];
  const taskModelContextWindows = inferenceGateway
    ? Object.fromEntries(
        enabledCatalogModels.flatMap((model) => {
          const contextWindow = model.metadata?.contextWindow;

          return typeof contextWindow === 'number' &&
            Number.isSafeInteger(contextWindow) &&
            contextWindow > 0
            ? [[model.id, contextWindow]]
            : [];
        }),
      )
    : {};
  const taskModelCosts = inferenceGateway
    ? Object.fromEntries(
        enabledCatalogModels.flatMap((model) => {
          const inputPricePerToken = model.metadata?.inputPricePerToken;
          const outputPricePerToken = model.metadata?.outputPricePerToken;

          return typeof inputPricePerToken === 'number' &&
            Number.isFinite(inputPricePerToken) &&
            inputPricePerToken >= 0 &&
            typeof outputPricePerToken === 'number' &&
            Number.isFinite(outputPricePerToken) &&
            outputPricePerToken >= 0
            ? [
                [
                  model.id,
                  {
                    input: inputPricePerToken * 1_000_000,
                    output: outputPricePerToken * 1_000_000,
                  },
                ],
              ]
            : [];
        }),
      )
    : {};
  const gatewayProviderKeyNames = [
    ...new Set([
      ...providerKeyNames,
      ...resolveProviderKeyNames({
        resolvedRoomoteModels: gatewaySwitchableModelIds,
      }),
    ]),
  ];
  const managedRoomoteInferenceSelected = [
    ...resolvedRoleModels,
    ...gatewaySwitchableModelIds,
  ].some(
    (modelId) =>
      resolveSetupModelProviderIdFromModel(modelId) ===
      ROOMOTE_INFERENCE_PROVIDER_ID,
  );
  const gatewayServedKeyNames = inferenceGateway
    ? gatewayProviderKeyNames.filter(
        (name) =>
          isInferenceGatewayCoveredEnvVar(name) &&
          ((name === ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME &&
            managedRoomoteInferenceSelected) ||
            normalizeConfiguredValue(runtimeEnv[name]) !== undefined ||
            normalizeConfiguredValue(persistedEnvVars[name]) !== undefined),
      )
    : [];
  const gatewayServedKeyNameSet = new Set(gatewayServedKeyNames);

  const resolvedProviderKeyValues = Object.fromEntries(
    providerKeyNames.flatMap((envVarName) => {
      if (gatewayServedKeyNameSet.has(envVarName)) {
        return [];
      }

      const value =
        (isSettingsOnlyProviderEnvVar(envVarName)
          ? undefined
          : normalizeConfiguredValue(runtimeEnv[envVarName])) ??
        normalizeConfiguredValue(persistedEnvVars[envVarName]);

      return value
        ? [[envVarName, rejectDevLoginInferencePlaceholder(value)]]
        : [];
    }),
  );

  for (const modelId of [...resolvedRoleModels, ...gatewaySwitchableModelIds]) {
    const instance = getOpenAiCompatibleProviderInstance(
      modelId?.split('/')[0] ?? '',
    );
    if (!instance) continue;
    const name = instance.protocolEnvVarName;
    const value =
      normalizeConfiguredValue(runtimeEnv[name]) ??
      normalizeConfiguredValue(persistedEnvVars[name]);
    if (value) resolvedProviderKeyValues[name] = value;
  }

  const usesOpenAiModel = [
    ...resolvedRoleModels,
    ...gatewaySwitchableModelIds,
  ].some(
    (modelId) =>
      typeof modelId === 'string' &&
      modelId.startsWith(`${CHATGPT_OPENCODE_PROVIDER_ID}/`),
  );
  const injectedOpenCodeAuthContent = usesOpenAiModel
    ? await resolveOpenCodeAuthContent({ executor })
    : null;
  const routeChatGptThroughGateway =
    inferenceGateway && injectedOpenCodeAuthContent != null;
  const chatGptFastMode = injectedOpenCodeAuthContent
    ? await isChatGptSubscriptionFastModeEnabled(executor)
    : false;
  const usesGitHubCopilotModel = [
    ...resolvedRoleModels,
    ...gatewaySwitchableModelIds,
  ].some(
    (modelId) =>
      typeof modelId === 'string' && modelId.startsWith('github-copilot/'),
  );
  const githubCopilotAuthContent = usesGitHubCopilotModel
    ? await resolveGitHubCopilotOpenCodeAuthContent(executor)
    : null;
  const routeGitHubCopilotThroughGateway =
    inferenceGateway && githubCopilotAuthContent != null;
  const usesXaiModel = [
    ...resolvedRoleModels,
    ...gatewaySwitchableModelIds,
  ].some(
    (modelId) =>
      typeof modelId === 'string' &&
      modelId.startsWith(`${XAI_OPENCODE_PROVIDER_ID}/`),
  );
  const xaiAccessToken = usesXaiModel
    ? await getFreshXaiAccessToken({ executor })
    : null;
  const routeXaiThroughGateway = inferenceGateway && xaiAccessToken != null;
  const xaiApiKeyFromOAuth: Record<string, string> =
    xaiAccessToken && !routeXaiThroughGateway
      ? { XAI_API_KEY: xaiAccessToken.access }
      : {};
  const directOpenCodeAuthContent = [
    injectedOpenCodeAuthContent,
    githubCopilotAuthContent,
  ].reduce<Record<string, unknown>>((merged, content) => {
    return content ? { ...merged, ...JSON.parse(content) } : merged;
  }, {});

  const xaiKeyAlreadyServed = gatewayServedKeyNameSet.has('XAI_API_KEY');
  const effectiveGatewayServedKeyNames =
    routeXaiThroughGateway && !xaiKeyAlreadyServed
      ? [...gatewayServedKeyNames, 'XAI_API_KEY']
      : gatewayServedKeyNames;

  const resolvedRoleEnv = Object.fromEntries(
    TASK_MODEL_ROLES.flatMap((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      if (inferenceGateway && !descriptor.includeInSandbox) {
        return [];
      }
      const fallbacks = resolvedFallbacks[role];
      const [firstFallback] = fallbacks;

      return [
        ...(resolvedModels[role]
          ? [[descriptor.modelEnvVar, resolvedModels[role]]]
          : []),
        ...(resolvedReasoningEfforts[role]
          ? [[descriptor.reasoningEnvVar, resolvedReasoningEfforts[role]]]
          : []),
        ...(firstFallback
          ? [
              [descriptor.fallbackModelEnvVar, firstFallback.modelId],
              ...(firstFallback.reasoningEffort
                ? [
                    [
                      descriptor.fallbackReasoningEnvVar,
                      firstFallback.reasoningEffort,
                    ],
                  ]
                : []),
            ]
          : []),
        ...(fallbacks.length > 1
          ? [
              [
                descriptor.fallbackChainEnvVar,
                serializeModelFallbackChain(fallbacks),
              ],
            ]
          : []),
      ];
    }),
  );

  return {
    ...resolvedRoleEnv,
    ...(providerKeyNames.length > 0 && {
      R_MODEL_ENV_KEYS: providerKeyNames.join(','),
    }),
    ...resolvedProviderKeyValues,
    ...xaiApiKeyFromOAuth,
    ...(effectiveGatewayServedKeyNames.length > 0 && {
      [INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME]:
        effectiveGatewayServedKeyNames.join(','),
    }),
    ...(Object.keys(taskModelContextWindows).length > 0 && {
      [TASK_MODEL_CONTEXT_WINDOWS_ENV_VAR_NAME]: JSON.stringify(
        taskModelContextWindows,
      ),
    }),
    ...(Object.keys(taskModelCosts).length > 0 && {
      [TASK_MODEL_COSTS_ENV_VAR_NAME]: JSON.stringify(taskModelCosts),
    }),
    ...(routeChatGptThroughGateway
      ? { [INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME]: '1' }
      : {}),
    ...(chatGptFastMode ? { [CHATGPT_FAST_MODE_ENV_VAR_NAME]: '1' } : {}),
    ...(routeGitHubCopilotThroughGateway
      ? { [INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME]: '1' }
      : {}),
    ...(routeXaiThroughGateway
      ? { [INFERENCE_GATEWAY_XAI_ENV_VAR_NAME]: '1' }
      : {}),
    ...(!routeChatGptThroughGateway &&
    !routeGitHubCopilotThroughGateway &&
    Object.keys(directOpenCodeAuthContent).length > 0
      ? { OPENCODE_AUTH_CONTENT: JSON.stringify(directOpenCodeAuthContent) }
      : {}),
  };
}
