import {
  and,
  db,
  deploymentSettings,
  environmentVariables,
  eq,
  inArray,
  isChatGptSubscriptionConnected,
  isGitHubCopilotSubscriptionConnected,
  isXaiSubscriptionConnected,
  isNull,
  resolveModelProviderEnvValue,
  type DatabaseOrTransaction,
} from '@roomote/db/server';
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  DEFAULT_MODEL_ROLE_REASONING_EFFORTS,
  rebaseRoomoteModelIdToUpstream,
  ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME,
  ROOMOTE_INFERENCE_PROVIDER_ID,
  XAI_SUBSCRIPTION_PROVIDER_ID,
  TASK_MODEL_CATALOG,
  TASK_MODEL_ROLE_DESCRIPTORS,
  TASK_MODEL_ROLE_DISPLAY_NAMES,
  TASK_MODEL_ROLES,
  SETUP_MODEL_PROVIDER_CATALOG,
  OPENAI_COMPATIBLE_PROTOCOL_OPTIONS,
  buildOpenAiCompatibleProviderId,
  buildOpenAiCompatibleProviderInstance,
  remapOpenAiCompatibleAdditionalEnvValues,
  buildRecommendedDeploymentModelConfig,
  buildSetupModelStatus,
  buildTaskModelOption,
  collectSetupModelProviderCredentialValues,
  getDefaultTaskModel,
  getOpenAiCompatibleProviderInstance,
  getSetupModelProviderAdditionalEnvFields,
  getSetupModelProviderEnvVarNames,
  getSetupModelProvider,
  getSetupProviderTaskModelPrefix,
  getTaskModelCatalog,
  getTaskModelProviderId,
  getEnabledTaskModels,
  isConfiguredEnvValue,
  isOpenAiCompatibleProviderId,
  isTaskModelIdDisabled,
  MAX_MODEL_FALLBACKS_PER_ROLE,
  normalizeOpenAiCompatibleConnectionSlug,
  normalizeModelFallbackConfig,
  normalizeOptionalReasoningEffort,
  normalizeSetupNewState,
  normalizeTaskModelId,
  normalizeTaskModelSettings,
  resolveTaskModelIdAlias,
  serializeModelFallbackConfig,
} from '@roomote/types';
import type {
  CodingModelRoutingRule,
  DeploymentModelConfig,
  ReasoningEffort,
  SetupModelProviderId,
  SetupModelStatus,
  TaskModelInputType,
  TaskModelMetadata,
  TaskModelOption,
  TaskModelRole,
  ModelFallbackConfig,
  ModelFallbackEntry,
  StoredModelFallbackConfig,
} from '@roomote/types';

import {
  getDeploymentRuntimeModelConfig,
  getDeploymentModelFallbackConfig,
  getDeploymentTaskModelSettings,
} from '@/lib/server/task-models';
import {
  getPersistedEnvironmentVariableValues,
  getPersistedEnvironmentVariableNames,
  upsertDeploymentEnvironmentVariables,
} from '../environment-variables';
import {
  applyModelsDevMetadata,
  fetchModelsDevCatalog,
  listXaiChatModelsFromCatalog,
  lookupModelMetadataFromCatalog,
  mergeMetadata,
  suggestModelsFromCatalog,
} from './models-dev';
import {
  appendRecommendedTaskModels,
  appendSelectedTaskModels,
  buildAutoAddedTaskModelSettings,
  collectConnectedTaskModelProviderIds,
} from './auto-add-models';
import {
  collectCandidateProviderCredentials,
  validateSetupModelProviderCredentials,
} from './provider-validation';
import {
  discoverProviderModels,
  getLocalTaskModelProviderIdFromModelId,
  getOpenAiCompatibleProtocolWarning,
  qualifyProviderModel,
  type LocalProviderConnectionInput,
  type LocalTaskModelProviderId,
  type TaskModelLookupResult,
} from './local-provider-discovery';
import {
  collectXaiCatalogModelUpdates,
  isXaiTaskProviderConnected,
  syncConnectedXaiTaskModels,
} from './xai-models';
import type { UserAuthSuccess } from '@/types';

const DEFAULT_DEPLOYMENT_ID = 'default';
const MODEL_METADATA_FETCH_TIMEOUT_MS = 10_000;

function assertAdmin(auth: UserAuthSuccess): asserts auth is UserAuthSuccess {
  if (!auth.isAdmin) {
    throw new Error('Unauthorized');
  }
}

type RuntimeModelFieldStatus = {
  effectiveModelId: string | null;
  persistedModelId: string | null;
  source: 'env' | 'database' | 'default' | 'same-as-coding';
  managedByEnv: boolean;
  reasoningEffort: ReasoningEffort | null;
  reasoningManagedByEnv: boolean;
};

type TaskModelSettingsRuntimeStatus = {
  [Role in TaskModelRole as (typeof TASK_MODEL_ROLE_DESCRIPTORS)[Role]['runtimeStatusKey']]: RuntimeModelFieldStatus;
};

type TaskModelSettingsResult = {
  defaultModelId: string;
  models: Array<{
    id: string;
    displayName: string;
    family: string;
    metadata: TaskModelMetadata | null;
    enabled: boolean;
    isDefault: boolean;
  }>;
  runtimeModels: TaskModelSettingsRuntimeStatus;
  helperModelOptions: Array<{
    id: string;
    displayName: string;
    family: string;
    metadata: TaskModelMetadata | null;
  }>;
  codingModelRoutingRules: CodingModelRoutingRule[];
  modelFallbacks: ModelFallbackConfig;
};

type TaskModelSuggestionResult = {
  suggestions: Array<{
    slug: string;
    displayName: string;
  }>;
};

function resolveEnvReasoningEffort(envVarName: string): ReasoningEffort | null {
  return isConfiguredEnvValue(process.env[envVarName])
    ? normalizeOptionalReasoningEffort(process.env[envVarName]!.trim())
    : null;
}

function resolveRuntimeReasoningStatus(
  envVarName: string,
  persistedReasoningEffort: ReasoningEffort | null,
): Pick<RuntimeModelFieldStatus, 'reasoningEffort' | 'reasoningManagedByEnv'> {
  const envReasoningEffort = resolveEnvReasoningEffort(envVarName);

  return {
    reasoningEffort: envReasoningEffort ?? persistedReasoningEffort,
    reasoningManagedByEnv: envReasoningEffort !== null,
  };
}

function resolveRuntimeModelStatus(options: {
  settingsDefaultModelId: string;
  persisted: DeploymentModelConfig;
}): TaskModelSettingsRuntimeStatus {
  return Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const envModel = isConfiguredEnvValue(process.env[descriptor.modelEnvVar])
        ? process.env[descriptor.modelEnvVar]!.trim()
        : null;
      const persistedModel = options.persisted[descriptor.modelConfigKey];
      const effectiveModel = envModel ?? persistedModel;
      const source: RuntimeModelFieldStatus['source'] = envModel
        ? 'env'
        : persistedModel
          ? 'database'
          : descriptor.modelFallback === 'deployment-default'
            ? 'default'
            : 'same-as-coding';

      return [
        descriptor.runtimeStatusKey,
        {
          effectiveModelId: effectiveModel
            ? normalizeTaskModelId(effectiveModel)
            : descriptor.modelFallback === 'deployment-default'
              ? options.settingsDefaultModelId
              : null,
          persistedModelId: persistedModel,
          source,
          managedByEnv: envModel !== null,
          ...resolveRuntimeReasoningStatus(
            descriptor.reasoningEnvVar,
            options.persisted[descriptor.reasoningConfigKey],
          ),
        } satisfies RuntimeModelFieldStatus,
      ];
    }),
  ) as TaskModelSettingsRuntimeStatus;
}

export async function getTaskModelSettingsCommand(
  auth: UserAuthSuccess,
): Promise<TaskModelSettingsResult> {
  assertAdmin(auth);
  await syncConnectedXaiTaskModels();

  const [
    settings,
    persistedRuntimeModelConfig,
    modelFallbacks,
    persistedEnvVarNames,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
    metadataCatalog,
  ] = await Promise.all([
    getDeploymentTaskModelSettings(),
    getDeploymentRuntimeModelConfig(),
    getDeploymentModelFallbackConfig(),
    getPersistedEnvironmentVariableNames(),
    isChatGptSubscriptionConnected(),
    isGitHubCopilotSubscriptionConnected(),
    isXaiSubscriptionConnected(),
    fetchModelsDevCatalog(
      AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
    ).catch(() => null),
  ]);
  const connectedProviderIds = collectConnectedTaskModelProviderIds({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
  });
  const envEffectiveModelIds = TASK_MODEL_ROLES.flatMap((role) => {
    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    const envModel = isConfiguredEnvValue(process.env[descriptor.modelEnvVar])
      ? process.env[descriptor.modelEnvVar]!.trim()
      : null;

    return envModel ? [envModel] : [];
  });
  const selectedModelIds = new Set(
    [
      settings.defaultModelId,
      ...envEffectiveModelIds,
      ...TASK_MODEL_ROLES.map(
        (role) =>
          persistedRuntimeModelConfig[
            TASK_MODEL_ROLE_DESCRIPTORS[role].modelConfigKey
          ],
      ),
    ]
      .filter((modelId): modelId is string => Boolean(modelId))
      .map(normalizeTaskModelId),
  );
  const catalogWithoutMetadataRefresh = appendSelectedTaskModels({
    models: appendRecommendedTaskModels({
      models: getTaskModelCatalog(settings).filter((model) => {
        const providerId = getTaskModelProviderId(model.id);

        return providerId !== null && connectedProviderIds.has(providerId);
      }),
      connectedProviderIds,
      metadataCatalog,
    }),
    selectedModelIds,
    connectedProviderIds,
  });
  const catalog = metadataCatalog
    ? catalogWithoutMetadataRefresh.map((model) =>
        applyModelsDevMetadata(metadataCatalog, model),
      )
    : catalogWithoutMetadataRefresh;

  return {
    defaultModelId: settings.defaultModelId,
    models: catalog.map((option) => ({
      ...option,
      metadata: option.metadata ?? null,
      enabled:
        settings.allowedModelIds.includes(option.id) ||
        selectedModelIds.has(option.id),
      isDefault: settings.defaultModelId === option.id,
    })),
    runtimeModels: resolveRuntimeModelStatus({
      settingsDefaultModelId: settings.defaultModelId,
      persisted: persistedRuntimeModelConfig,
    }),
    helperModelOptions: catalog.map(
      ({ id, displayName, family, metadata }) => ({
        id,
        displayName,
        family,
        metadata: metadata ?? null,
      }),
    ),
    codingModelRoutingRules: settings.codingModelRoutingRules ?? [],
    modelFallbacks,
  };
}

type ModelFallbackConfigInput = {
  enabled: boolean;
  roles: Partial<
    Record<TaskModelRole, ModelFallbackEntry | ModelFallbackEntry[]>
  >;
};

function assertValidModelFallbackLists(
  roles: ModelFallbackConfigInput['roles'],
) {
  for (const role of TASK_MODEL_ROLES) {
    const fallbacks = roles[role];
    if (!Array.isArray(fallbacks)) continue;
    if (fallbacks.length > MAX_MODEL_FALLBACKS_PER_ROLE) {
      throw new Error('Choose up to five fallback models per role.');
    }
    const modelIds = new Set(
      fallbacks.map(({ modelId }) =>
        resolveTaskModelIdAlias(normalizeTaskModelId(modelId)),
      ),
    );
    if (modelIds.size < fallbacks.length) {
      throw new Error('Choose each fallback model only once per role.');
    }
  }
}

export async function updateModelFallbackConfigCommand(
  auth: UserAuthSuccess,
  input: ModelFallbackConfigInput,
): Promise<{ success: true; modelFallbacks: ModelFallbackConfig }> {
  assertAdmin(auth);
  assertValidModelFallbackLists(input.roles);
  const [settings, runtimeModelConfig, storedFallbacks] = await Promise.all([
    getDeploymentTaskModelSettings(),
    getDeploymentRuntimeModelConfig(),
    getDeploymentModelFallbackConfig(),
  ]);
  const enabledModels = new Map(
    getEnabledTaskModels(settings).map((model) => [model.id, model]),
  );
  const runtimeModels = resolveRuntimeModelStatus({
    settingsDefaultModelId: settings.defaultModelId,
    persisted: runtimeModelConfig,
  });
  const normalized = normalizeModelFallbackConfig(input);

  for (const role of TASK_MODEL_ROLES) {
    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    const activeModel =
      runtimeModels[descriptor.runtimeStatusKey].effectiveModelId ??
      runtimeModels.codingModel.effectiveModelId;

    const roleName = TASK_MODEL_ROLE_DISPLAY_NAMES[role];

    for (const fallback of normalized.roles[role] ?? []) {
      const isStoredUnchanged = storedFallbacks.roles[role]?.some(
        ({ modelId, reasoningEffort }) =>
          modelId === fallback.modelId &&
          reasoningEffort === fallback.reasoningEffort,
      );
      if (isStoredUnchanged) continue;

      const model = enabledModels.get(fallback.modelId);
      if (!model) {
        const displayName =
          getTaskModelCatalog(settings).find(
            ({ id }) => id === fallback.modelId,
          )?.displayName ?? fallback.modelId;
        throw new Error(
          `Choose an enabled fallback model for ${roleName}. ${displayName} is not enabled.`,
        );
      }
      if (fallback.modelId === activeModel) {
        throw new Error(
          `The ${roleName} fallback must differ from its default model, ${model.displayName}.`,
        );
      }
      const metadata = model.metadata;
      if (fallback.reasoningEffort && metadata?.supportsReasoning === false) {
        throw new Error(
          `${model.displayName} does not support reasoning levels.`,
        );
      }
      if (
        fallback.reasoningEffort &&
        metadata?.supportedReasoningEfforts &&
        !metadata.supportedReasoningEfforts.includes(fallback.reasoningEffort)
      ) {
        throw new Error(
          `${model.displayName} does not support that reasoning level.`,
        );
      }
    }
  }

  const stored = serializeModelFallbackConfig(normalized);
  await db
    .insert(deploymentSettings)
    .values({ id: DEFAULT_DEPLOYMENT_ID, modelFallbackConfig: stored })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: { modelFallbackConfig: stored, updatedAt: new Date() },
    });
  return { success: true, modelFallbacks: normalized };
}

type TaskModelRoleDefault = {
  effectiveModelId: string | null;
  reasoningEffort: ReasoningEffort | null;
};

export async function getTaskModelRoleDefaultsCommand(
  _auth: UserAuthSuccess,
): Promise<{
  defaultModelId: string;
  roles: Record<TaskModelRole, TaskModelRoleDefault>;
}> {
  const [settings, persistedRuntimeModelConfig] = await Promise.all([
    getDeploymentTaskModelSettings(),
    getDeploymentRuntimeModelConfig(),
  ]);
  const runtimeModels = resolveRuntimeModelStatus({
    settingsDefaultModelId: settings.defaultModelId,
    persisted: persistedRuntimeModelConfig,
  });
  const pick = (status: RuntimeModelFieldStatus): TaskModelRoleDefault => ({
    effectiveModelId: status.effectiveModelId,
    reasoningEffort: status.reasoningEffort,
  });

  return {
    defaultModelId: settings.defaultModelId,
    roles: Object.fromEntries(
      TASK_MODEL_ROLES.map((role) => [
        role,
        pick(runtimeModels[TASK_MODEL_ROLE_DESCRIPTORS[role].runtimeStatusKey]),
      ]),
    ) as Record<TaskModelRole, TaskModelRoleDefault>,
  };
}

async function getDeploymentSetupNewState(
  executor: DatabaseOrTransaction = db,
) {
  const [settings] = await executor
    .select({ setupNewState: deploymentSettings.setupNewState })
    .from(deploymentSettings)
    .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
    .limit(1);

  return normalizeSetupNewState(settings?.setupNewState ?? {});
}

export async function getPersistedRawTaskModelSettings(
  executor: DatabaseOrTransaction = db,
): Promise<unknown> {
  const [settings] = await executor
    .select({ taskModelSettings: deploymentSettings.taskModelSettings })
    .from(deploymentSettings)
    .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
    .limit(1);

  return settings?.taskModelSettings ?? null;
}

export async function getTaskModelProviderSetupCommand(
  auth: UserAuthSuccess,
): Promise<{ providerSetup: SetupModelStatus; trialInferenceActive: boolean }> {
  assertAdmin(auth);

  const [
    persistedRuntimeModelConfig,
    persistedEnvVarNames,
    setupNewState,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
    persistedTaskModelSettings,
  ] = await Promise.all([
    getDeploymentRuntimeModelConfig(),
    getPersistedEnvironmentVariableNames(),
    getDeploymentSetupNewState(),
    isChatGptSubscriptionConnected(),
    isGitHubCopilotSubscriptionConnected(),
    isXaiSubscriptionConnected(),
    getDeploymentTaskModelSettings(),
  ]);

  const openAiCompatibleEnvNames = persistedEnvVarNames.filter((name) => {
    if (!name.startsWith('OPENAI_COMPATIBLE_')) {
      return false;
    }
    return (
      name.endsWith('_BASE_URL') ||
      name.endsWith('_LABEL') ||
      name === 'OPENAI_COMPATIBLE_BASE_URL'
    );
  });

  const catalogNonSecretEnvNames = SETUP_MODEL_PROVIDER_CATALOG.flatMap(
    (provider) => [
      ...(provider.authKind === 'endpoint' && provider.envVarName
        ? [provider.envVarName]
        : []),
      ...getSetupModelProviderAdditionalEnvFields(provider)
        .filter((field) => !field.secret)
        .map((field) => field.envVarName),
    ],
  );

  const persistedAdditionalEnvValues =
    await getPersistedEnvironmentVariableValues([
      ...new Set([...catalogNonSecretEnvNames, ...openAiCompatibleEnvNames]),
    ]);

  const providerSetup = buildSetupModelStatus({
    runtimeEnv: process.env,
    persistedModelConfig: persistedRuntimeModelConfig,
    persistedEnvVarNames,
    persistedEnvVarValues: persistedAdditionalEnvValues,
    selectedProvider: setupNewState.modelProvider,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
  });

  return {
    providerSetup,
    trialInferenceActive: isTrialInferenceActive({
      modelProvider: setupNewState.modelProvider,
      taskModelSettings: persistedTaskModelSettings,
      runtimeModelConfig: persistedRuntimeModelConfig,
    }),
  };
}

export async function autoAddConnectedSubscriptionTaskModels(
  providerId: SetupModelProviderId,
): Promise<number> {
  const provider = getSetupModelProvider(providerId);
  const [
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
    metadataCatalog,
  ] = await Promise.all([
    isChatGptSubscriptionConnected(),
    isGitHubCopilotSubscriptionConnected(),
    isXaiSubscriptionConnected(),
    fetchModelsDevCatalog(
      AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
    ).catch(() => null),
  ]);

  const addedRecommended = await db.transaction(async (tx) => {
    const [persistedEnvVarNames, persistedTaskModels] = await Promise.all([
      getPersistedEnvironmentVariableNames(tx),
      getPersistedRawTaskModelSettings(tx),
    ]);
    const connectedProviderIds = new Set<string>([
      provider.id,
      ...collectConnectedTaskModelProviderIds({
        runtimeEnv: process.env,
        persistedEnvVarNames,
        chatgptConnected,
        githubCopilotConnected,
        xaiSubscriptionConnected,
      }),
    ]);
    const autoAdd = buildAutoAddedTaskModelSettings({
      provider,
      persistedTaskModelSettings: persistedTaskModels,
      connectedProviderIds,
      metadataCatalog,
    });

    if (!autoAdd) {
      return 0;
    }

    await tx
      .insert(deploymentSettings)
      .values({
        id: DEFAULT_DEPLOYMENT_ID,
        taskModelSettings: autoAdd.taskModelSettings,
      })
      .onConflictDoUpdate({
        target: deploymentSettings.id,
        set: {
          taskModelSettings: autoAdd.taskModelSettings,
          updatedAt: new Date(),
        },
      });

    return autoAdd.addedModels.length;
  });

  if (providerId !== XAI_SUBSCRIPTION_PROVIDER_ID) {
    return addedRecommended;
  }

  return addedRecommended + (await syncConnectedXaiTaskModels());
}

export async function saveTaskModelProviderCommand(
  auth: UserAuthSuccess,
  input: {
    provider: SetupModelProviderId;
    apiKey?: string;
    additionalEnvValues?: Record<string, string>;
    connectionName?: string;
  },
): Promise<{
  providerSetup: SetupModelStatus;
  addedRecommendedModelCount: number;
  addedDiscoveredModelCount: number;
  discoveryError: string | null;
  validationWarning: string | null;
}> {
  assertAdmin(auth);

  let providerId = input.provider;
  let suppliedAdditionalEnvValues = input.additionalEnvValues;

  if (
    providerId === OPENAI_COMPATIBLE_PROVIDER_ID ||
    isOpenAiCompatibleProviderId(providerId)
  ) {
    if (providerId === OPENAI_COMPATIBLE_PROVIDER_ID) {
      const slug = normalizeOpenAiCompatibleConnectionSlug(
        input.connectionName,
      );

      if (slug) {
        providerId = buildOpenAiCompatibleProviderId(
          slug,
        ) as SetupModelProviderId;

        const instance = buildOpenAiCompatibleProviderInstance(slug, {
          label: input.connectionName?.trim() || slug,
        });
        suppliedAdditionalEnvValues = remapOpenAiCompatibleAdditionalEnvValues({
          instance,
          connectionName: input.connectionName,
          additionalEnvValues: input.additionalEnvValues,
          templateBaseUrl: 'omit',
        });
      } else if (input.connectionName?.trim()) {
        throw new Error(
          'Enter a valid connection name for the OpenAI-compatible endpoint.',
        );
      }
    }
  }

  const provider = getSetupModelProvider(providerId);

  if (provider.id === ROOMOTE_INFERENCE_PROVIDER_ID) {
    throw new Error('Roomote inference is managed by your hosting provider.');
  }

  if (provider.authKind === 'oauth') {
    throw new Error(
      `${provider.label} is connected with a subscription account from the Models settings page and does not use an API key.`,
    );
  }

  const [chatgptConnected, xaiSubscriptionConnected] = await Promise.all([
    isChatGptSubscriptionConnected(),
    isXaiSubscriptionConnected(),
  ]);

  let validationWarning: string | null = null;
  if (!provider.dynamicModels) {
    const warning = await validateSetupModelProviderCredentials({
      provider,
      apiKey: input.apiKey,
      additionalEnvValues: suppliedAdditionalEnvValues,
      action: 'save it',
      modelId:
        buildRecommendedDeploymentModelConfig(provider).roomoteModel ??
        provider.defaultRoomoteModel,
    });
    validationWarning = warning?.message ?? null;
  } else {
    const {
      values,
      clearedEnvVarNames,
      changedValues,
      clearedPersistedEnvVarNames,
    } = await collectCandidateProviderCredentials({
      provider,
      apiKey: input.apiKey,
      additionalEnvValues: suppliedAdditionalEnvValues,
      action: 'save it',
    });

    if (changedValues.length > 0 || clearedPersistedEnvVarNames.length > 0) {
      const candidateValueByName = new Map(
        values.map(({ name, value }) => [name, value]),
      );
      const secretField = getSetupModelProviderAdditionalEnvFields(
        provider,
      ).find((field) => field.secret);
      const probe = await discoverProviderModels({
        provider: provider.id as LocalTaskModelProviderId,
        baseUrl: provider.envVarName
          ? candidateValueByName.get(provider.envVarName)
          : undefined,
        apiKey: secretField
          ? clearedEnvVarNames.includes(secretField.envVarName)
            ? null
            : candidateValueByName.get(secretField.envVarName)
          : undefined,
      });

      if (
        probe.error &&
        (probe.failureReason === 'invalid_credentials' ||
          probe.failureReason === 'invalid_endpoint')
      ) {
        throw new Error(`${provider.label}: ${probe.error}`);
      }

      const instance = getOpenAiCompatibleProviderInstance(provider.id);
      if (instance && !probe.error) {
        validationWarning = await getOpenAiCompatibleProtocolWarning({
          provider: provider.id as LocalTaskModelProviderId,
          baseUrl: provider.envVarName
            ? candidateValueByName.get(provider.envVarName)
            : undefined,
          apiKey: secretField
            ? clearedEnvVarNames.includes(secretField.envVarName)
              ? null
              : candidateValueByName.get(secretField.envVarName)
            : undefined,
          protocol: OPENAI_COMPATIBLE_PROTOCOL_OPTIONS.find(
            ({ value }) =>
              value === candidateValueByName.get(instance.protocolEnvVarName),
          )?.value,
        });
      }
    }
  }

  let addedRecommendedModelCount = 0;
  const metadataCatalog = await fetchModelsDevCatalog(
    AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
  ).catch(() => null);

  await db.transaction(async (tx) => {
    const [currentSetupNewState, persistedEnvVarNames, persistedTaskModels] =
      await Promise.all([
        getDeploymentSetupNewState(tx),
        getPersistedEnvironmentVariableNames(tx),
        getPersistedRawTaskModelSettings(tx),
      ]);
    const persistedEnvVarNameSet = new Set(persistedEnvVarNames);
    const { values: credentialValues, clearedEnvVarNames } =
      collectSetupModelProviderCredentialValues({
        provider,
        apiKey: input.apiKey,
        additionalEnvValues: suppliedAdditionalEnvValues,
        isEnvVarSatisfied: (envVarName) =>
          persistedEnvVarNameSet.has(envVarName) ||
          isConfiguredEnvValue(process.env[envVarName]),
        action: 'save it',
      });

    if (credentialValues.length > 0) {
      await upsertDeploymentEnvironmentVariables(tx, {
        userId: auth.userId,
        values: credentialValues,
      });
    }

    const clearedPersistedEnvVarNames = clearedEnvVarNames.filter((name) =>
      persistedEnvVarNameSet.has(name),
    );

    if (clearedPersistedEnvVarNames.length > 0) {
      await tx
        .delete(environmentVariables)
        .where(
          and(
            isNull(environmentVariables.userId),
            inArray(environmentVariables.name, clearedPersistedEnvVarNames),
          ),
        );
    }

    const connectedProviderIds = new Set<string>([
      provider.id,
      ...collectConnectedTaskModelProviderIds({
        runtimeEnv: process.env,
        persistedEnvVarNames,
        chatgptConnected,
        xaiSubscriptionConnected,
      }),
    ]);
    const autoAdd = buildAutoAddedTaskModelSettings({
      provider,
      persistedTaskModelSettings: persistedTaskModels,
      connectedProviderIds,
      metadataCatalog,
    });

    addedRecommendedModelCount = autoAdd?.addedModels.length ?? 0;

    const setupNewState = normalizeSetupNewState({
      ...currentSetupNewState,
      modelProvider: provider.id,
      lastInteractedByUserId: auth.userId,
    });

    await tx
      .insert(deploymentSettings)
      .values({
        id: DEFAULT_DEPLOYMENT_ID,
        setupNewState,
        ...(autoAdd ? { taskModelSettings: autoAdd.taskModelSettings } : {}),
      })
      .onConflictDoUpdate({
        target: deploymentSettings.id,
        set: {
          setupNewState,
          ...(autoAdd ? { taskModelSettings: autoAdd.taskModelSettings } : {}),
          updatedAt: new Date(),
        },
      });
  });

  let addedDiscoveredModelCount = 0;
  let discoveryError: string | null = null;

  if (provider.dynamicModels) {
    const discovery = await discoverProviderModelsCommand(auth, {
      provider: provider.id as LocalTaskModelProviderId,
    });
    discoveryError = discovery.error;

    if (!discovery.error && discovery.models.length > 0) {
      await db.transaction(async (tx) => {
        const persistedTaskModels = await getPersistedRawTaskModelSettings(tx);
        const currentSettings = normalizeTaskModelSettings(persistedTaskModels);
        const modelsById = new Map(
          (currentSettings.models ?? []).map((model) => [model.id, model]),
        );

        for (const model of discovery.models) {
          if (modelsById.has(model.modelId)) {
            continue;
          }

          modelsById.set(
            model.modelId,
            buildTaskModelOption({
              id: model.modelId,
              displayName: model.displayName ?? model.modelId,
              family: model.family ?? undefined,
              metadata: model.metadata,
            }),
          );
          addedDiscoveredModelCount += 1;
        }

        if (addedDiscoveredModelCount === 0) {
          return;
        }

        const models = [...modelsById.values()];
        await tx
          .insert(deploymentSettings)
          .values({
            id: DEFAULT_DEPLOYMENT_ID,
            taskModelSettings: normalizeTaskModelSettings({
              ...currentSettings,
              models,
              allowedModelIds: [
                ...new Set([
                  ...currentSettings.allowedModelIds,
                  ...discovery.models.map((model) => model.modelId),
                ]),
              ],
            }),
          })
          .onConflictDoUpdate({
            target: deploymentSettings.id,
            set: {
              taskModelSettings: normalizeTaskModelSettings({
                ...currentSettings,
                models,
                allowedModelIds: [
                  ...new Set([
                    ...currentSettings.allowedModelIds,
                    ...discovery.models.map((model) => model.modelId),
                  ]),
                ],
              }),
              updatedAt: new Date(),
            },
          });
      });
    }
  }

  if (provider.id === 'xai') {
    addedDiscoveredModelCount += await syncConnectedXaiTaskModels();
  }

  return {
    ...(await getTaskModelProviderSetupCommand(auth)),
    addedRecommendedModelCount,
    addedDiscoveredModelCount,
    discoveryError,
    validationWarning,
  };
}

function isTrialInferenceActive({
  modelProvider,
  taskModelSettings,
  runtimeModelConfig,
}: {
  modelProvider: SetupModelProviderId | null;
  taskModelSettings: ReturnType<typeof normalizeTaskModelSettings>;
  runtimeModelConfig: DeploymentModelConfig;
}): boolean {
  return (
    modelProvider === ROOMOTE_INFERENCE_PROVIDER_ID ||
    (taskModelSettings.models ?? []).some((model) =>
      isModelIdForProvider(model.id, ROOMOTE_INFERENCE_PROVIDER_ID),
    ) ||
    TASK_MODEL_ROLES.some((role) => {
      const modelId =
        runtimeModelConfig[TASK_MODEL_ROLE_DESCRIPTORS[role].modelConfigKey];

      return (
        modelId !== null &&
        isModelIdForProvider(modelId, ROOMOTE_INFERENCE_PROVIDER_ID)
      );
    })
  );
}

function countRemainingConnectedModelProviders(
  providerSetup: SetupModelStatus,
  options: { deletingProviderId: SetupModelProviderId; trialActive: boolean },
) {
  return providerSetup.providers.filter(
    (provider) =>
      provider.id !== options.deletingProviderId &&
      (provider.runtimeApiKeySatisfied || provider.savedApiKeySatisfied) &&
      (provider.id !== ROOMOTE_INFERENCE_PROVIDER_ID || options.trialActive),
  ).length;
}

function isModelIdForProvider(
  modelId: string,
  providerId: SetupModelProviderId,
) {
  return getTaskModelProviderId(modelId) === providerId;
}

function clearRuntimeModelForProvider(
  modelId: string | null,
  providerId: SetupModelProviderId,
) {
  return modelId && isModelIdForProvider(modelId, providerId) ? null : modelId;
}

function pruneModelFallbackConfig(
  rawConfig: unknown,
  keepFallback: (role: TaskModelRole, modelId: string) => boolean,
): StoredModelFallbackConfig | null {
  if (rawConfig == null) return null;

  const config = normalizeModelFallbackConfig(rawConfig);
  return serializeModelFallbackConfig({
    ...config,
    roles: Object.fromEntries(
      TASK_MODEL_ROLES.map((role) => [
        role,
        config.roles[role]?.filter(({ modelId }) =>
          keepFallback(role, modelId),
        ),
      ]),
    ),
  });
}

function removeTaskModelsForProvider({
  settings,
  runtimeModelConfig,
  modelFallbackConfig,
  providerId,
}: {
  settings: ReturnType<typeof normalizeTaskModelSettings>;
  runtimeModelConfig: DeploymentModelConfig;
  modelFallbackConfig: unknown;
  providerId: SetupModelProviderId;
}) {
  const currentModels = settings.models ?? [];
  const models = currentModels.filter(
    (model) => !isModelIdForProvider(model.id, providerId),
  );
  const removedModelIds = new Set(
    currentModels
      .filter((model) => isModelIdForProvider(model.id, providerId))
      .map((model) => model.id),
  );

  const allowedModelIds = settings.allowedModelIds.filter(
    (modelId) => !removedModelIds.has(modelId),
  );

  const taskModelSettings = normalizeTaskModelSettings({
    ...settings,
    models,
    allowedModelIds,
    defaultModelId: removedModelIds.has(settings.defaultModelId)
      ? (allowedModelIds[0] ?? models[0]?.id ?? '')
      : settings.defaultModelId,
    catalogSyncedModelIds: settings.catalogSyncedModelIds,
  });

  const nextRuntimeModelConfig = {
    ...runtimeModelConfig,
    ...Object.fromEntries(
      TASK_MODEL_ROLES.map((role) => {
        const modelConfigKey = TASK_MODEL_ROLE_DESCRIPTORS[role].modelConfigKey;
        return [
          modelConfigKey,
          clearRuntimeModelForProvider(
            runtimeModelConfig[modelConfigKey],
            providerId,
          ),
        ];
      }),
    ),
  } as DeploymentModelConfig;
  const nextRuntimeModels = resolveRuntimeModelStatus({
    settingsDefaultModelId: taskModelSettings.defaultModelId,
    persisted: nextRuntimeModelConfig,
  });

  return {
    taskModelSettings,
    runtimeModelConfig: nextRuntimeModelConfig,
    modelFallbackConfig: pruneModelFallbackConfig(
      modelFallbackConfig,
      (role, modelId) => {
        const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
        const activeModel =
          nextRuntimeModels[descriptor.runtimeStatusKey].effectiveModelId ??
          nextRuntimeModels.codingModel.effectiveModelId;
        return (
          taskModelSettings.allowedModelIds.includes(modelId) &&
          modelId !== activeModel
        );
      },
    ),
  };
}

export async function deleteTaskModelProviderCommand(
  auth: UserAuthSuccess,
  input: {
    provider: SetupModelProviderId;
  },
): Promise<{ providerSetup: SetupModelStatus }> {
  assertAdmin(auth);

  const provider = getSetupModelProvider(input.provider);

  if (provider.authKind === 'oauth') {
    throw new Error(
      `${provider.label} is connected with a subscription account and cannot be deleted here.`,
    );
  }

  await db.transaction(async (tx) => {
    const [
      persistedRuntimeModelConfig,
      persistedEnvVarNames,
      setupNewState,
      chatgptConnected,
      githubCopilotConnected,
      xaiSubscriptionConnected,
      persistedTaskModelSettings,
      persistedDeployment,
    ] = await Promise.all([
      getDeploymentRuntimeModelConfig(),
      getPersistedEnvironmentVariableNames(tx),
      getDeploymentSetupNewState(tx),
      isChatGptSubscriptionConnected(),
      isGitHubCopilotSubscriptionConnected(),
      isXaiSubscriptionConnected(),
      getDeploymentTaskModelSettings(),
      tx
        .select({ modelFallbackConfig: deploymentSettings.modelFallbackConfig })
        .from(deploymentSettings)
        .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
        .limit(1)
        .then(([row]) => row),
    ]);

    const providerSetup = buildSetupModelStatus({
      runtimeEnv: process.env,
      persistedModelConfig: persistedRuntimeModelConfig,
      persistedEnvVarNames,
      selectedProvider: setupNewState.modelProvider,
      chatgptConnected,
      githubCopilotConnected,
      xaiSubscriptionConnected,
    });
    const providerStatus = providerSetup.providers.find(
      (candidate) => candidate.id === provider.id,
    );

    const xaiKeyOnlyDelete =
      provider.id === 'xai' &&
      xaiSubscriptionConnected &&
      Boolean(providerSetup.xaiApiKeyConnected);

    if (!providerStatus?.savedApiKeySatisfied) {
      throw new Error(`${provider.label} does not have saved credentials.`);
    }

    const trialActive = isTrialInferenceActive({
      modelProvider: setupNewState.modelProvider,
      taskModelSettings: persistedTaskModelSettings,
      runtimeModelConfig: persistedRuntimeModelConfig,
    });

    if (
      !xaiKeyOnlyDelete &&
      countRemainingConnectedModelProviders(providerSetup, {
        deletingProviderId: provider.id,
        trialActive,
      }) < 1
    ) {
      throw new Error('Keep at least one inference provider connected.');
    }

    const providerEnvVarNames = getSetupModelProviderEnvVarNames(provider);

    if (providerEnvVarNames.length > 0) {
      await tx
        .delete(environmentVariables)
        .where(
          and(
            isNull(environmentVariables.userId),
            inArray(environmentVariables.name, providerEnvVarNames),
          ),
        );
    }

    if (xaiKeyOnlyDelete) {
      return;
    }

    const nextModelState = removeTaskModelsForProvider({
      settings: persistedTaskModelSettings,
      runtimeModelConfig: persistedRuntimeModelConfig,
      modelFallbackConfig: persistedDeployment?.modelFallbackConfig,
      providerId: provider.id,
    });
    const nextSetupNewState = normalizeSetupNewState({
      ...setupNewState,
      modelProvider:
        setupNewState.modelProvider === provider.id
          ? null
          : setupNewState.modelProvider,
      lastInteractedByUserId: auth.userId,
    });

    await tx
      .insert(deploymentSettings)
      .values({
        id: DEFAULT_DEPLOYMENT_ID,
        taskModelSettings: nextModelState.taskModelSettings,
        runtimeModelConfig: nextModelState.runtimeModelConfig,
        modelFallbackConfig: nextModelState.modelFallbackConfig,
        setupNewState: nextSetupNewState,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: deploymentSettings.id,
        set: {
          taskModelSettings: nextModelState.taskModelSettings,
          runtimeModelConfig: nextModelState.runtimeModelConfig,
          modelFallbackConfig: nextModelState.modelFallbackConfig,
          setupNewState: nextSetupNewState,
          updatedAt: new Date(),
        },
      });
  });

  return getTaskModelProviderSetupCommand(auth);
}

export async function getLaunchTaskModelsCommand(_auth: UserAuthSuccess) {
  await syncConnectedXaiTaskModels();

  const [
    settings,
    persistedRuntimeModelConfig,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
    persistedEnvVarNames,
  ] = await Promise.all([
    getDeploymentTaskModelSettings(),
    getDeploymentRuntimeModelConfig(),
    isChatGptSubscriptionConnected(),
    isGitHubCopilotSubscriptionConnected(),
    isXaiSubscriptionConnected(),
    getPersistedEnvironmentVariableNames(),
  ]);
  const providerSetup = buildSetupModelStatus({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
  });
  const connectedProviderIds = collectConnectedTaskModelProviderIds({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
  });
  const isApiKeyProviderConnected = (providerId: SetupModelProviderId) =>
    Boolean(
      providerSetup.providers.find(
        (provider) =>
          provider.id === providerId &&
          (provider.savedApiKeySatisfied || provider.runtimeApiKeySatisfied),
      ),
    );
  const enabledModels = getEnabledTaskModels(settings);
  const defaultModel = getDefaultTaskModel(settings);
  const runtimeModels = resolveRuntimeModelStatus({
    settingsDefaultModelId: settings.defaultModelId,
    persisted: persistedRuntimeModelConfig,
  });
  const defaultFastModelId =
    runtimeModels.orchestrationModel.effectiveModelId ?? defaultModel.id;
  const selectableModels = appendSelectedTaskModels({
    models: enabledModels,
    selectedModelIds: new Set([defaultFastModelId]),
    connectedProviderIds,
  });

  return {
    defaultModelId: defaultModel.id,
    defaultReasoningEffort:
      runtimeModels.codingModel.reasoningEffort ??
      DEFAULT_MODEL_ROLE_REASONING_EFFORTS.coding,
    defaultFastModelId,
    defaultFastReasoningEffort:
      runtimeModels.orchestrationModel.reasoningEffort ??
      DEFAULT_MODEL_ROLE_REASONING_EFFORTS.orchestration,
    chatgptConnected,
    openaiConnected: isApiKeyProviderConnected('openai'),
    xaiSubscriptionConnected,
    xaiConnected: isApiKeyProviderConnected('xai'),
    models: selectableModels.map((option) => ({
      ...option,
      isDefault: option.id === defaultModel.id,
    })),
  };
}

export async function updateTaskModelSettingsCommand(
  auth: UserAuthSuccess,
  input: {
    models: Array<{
      id: string;
      displayName: string;
      family?: string;
      metadata?: TaskModelMetadata | null;
    }>;
    allowedModelIds: string[];
    defaultModelId: string;
    orchestrationModelId?: string | null;
    helperModelId: string | null;
    visionModelId: string | null;
    audioVideoModelId?: string | null;
    codeReviewModelId: string | null;
    exploreModelId?: string | null;
    planningModelId: string | null;
    codingModelReasoningEffort: ReasoningEffort | null;
    orchestrationModelReasoningEffort?: ReasoningEffort | null;
    helperModelReasoningEffort: ReasoningEffort | null;
    visionModelReasoningEffort: ReasoningEffort | null;
    audioVideoModelReasoningEffort?: ReasoningEffort | null;
    codeReviewModelReasoningEffort: ReasoningEffort | null;
    exploreModelReasoningEffort?: ReasoningEffort | null;
    planningModelReasoningEffort: ReasoningEffort | null;
    codingModelRoutingRules?: CodingModelRoutingRule[];
  },
): Promise<
  | {
      success: true;
      settings: Awaited<ReturnType<typeof getTaskModelSettingsCommand>>;
    }
  | {
      success: false;
      fieldErrors: {
        models?: string;
        allowedModelIds?: string;
        defaultModelId?: string;
        orchestrationModelId?: string;
        helperModelId?: string;
        visionModelId?: string;
        audioVideoModelId?: string;
        codeReviewModelId?: string;
        exploreModelId?: string;
        planningModelId?: string;
        codingModelRoutingRules?: string;
      };
    }
> {
  assertAdmin(auth);

  const fieldErrors: {
    models?: string;
    allowedModelIds?: string;
    defaultModelId?: string;
    orchestrationModelId?: string;
    helperModelId?: string;
    visionModelId?: string;
    audioVideoModelId?: string;
    codeReviewModelId?: string;
    exploreModelId?: string;
    planningModelId?: string;
    codingModelRoutingRules?: string;
  } = {};
  const models = (() => {
    try {
      return input.models.map((model) => buildTaskModelOption(model));
    } catch {
      fieldErrors.models = 'Add valid models before saving.';
      return [];
    }
  })();
  const modelIds = models.map((model) => model.id);
  const knownModelIds = new Set<string>(modelIds);
  const allowedModelIds = [
    ...new Set(input.allowedModelIds.map(normalizeTaskModelId)),
  ].filter(Boolean);
  const normalizedDefaultModelId = normalizeTaskModelId(input.defaultModelId);
  const normalizedRoleModelIds = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const value = input[descriptor.settingsModelInputKey];

      return [
        role,
        role === 'coding'
          ? normalizedDefaultModelId
          : value === undefined
            ? descriptor.settingsModelInputOptional
              ? undefined
              : null
            : value === null
              ? null
              : normalizeTaskModelId(value),
      ];
    }),
  ) as Record<TaskModelRole, string | null | undefined>;
  const normalizedRoleReasoningEfforts = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const value = input[descriptor.settingsReasoningInputKey];

      return [
        role,
        value === undefined && descriptor.settingsModelInputOptional
          ? undefined
          : normalizeOptionalReasoningEffort(value),
      ];
    }),
  ) as Record<TaskModelRole, ReasoningEffort | null | undefined>;
  const codingModelRoutingRules = input.codingModelRoutingRules?.map(
    (rule) => ({
      ...rule,
      modelId: normalizeTaskModelId(rule.modelId),
      condition: rule.condition.trim(),
    }),
  );

  if (models.length === 0) {
    fieldErrors.models = 'Add at least one model.';
  } else if (new Set(modelIds).size !== modelIds.length) {
    fieldErrors.models = 'Each model slug must be unique.';
  }

  if (allowedModelIds.length === 0) {
    fieldErrors.allowedModelIds = 'Enable at least one model.';
  }

  if (allowedModelIds.some((modelId) => !knownModelIds.has(modelId))) {
    fieldErrors.allowedModelIds = 'One or more selected models are invalid.';
  }

  if (!knownModelIds.has(normalizedDefaultModelId)) {
    fieldErrors.defaultModelId = 'Choose a valid default model.';
  } else if (!allowedModelIds.includes(normalizedDefaultModelId)) {
    fieldErrors.defaultModelId = 'The default model must be enabled.';
  }

  if (
    codingModelRoutingRules?.some(
      (rule) =>
        !allowedModelIds.includes(rule.modelId) ||
        !knownModelIds.has(rule.modelId),
    )
  ) {
    fieldErrors.codingModelRoutingRules =
      'Routing rules must use enabled models.';
  } else if (
    codingModelRoutingRules?.some(
      (rule) =>
        rule.reasoningEffort !== null &&
        models.find((model) => model.id === rule.modelId)?.metadata
          ?.supportsReasoning === false,
    )
  ) {
    fieldErrors.codingModelRoutingRules =
      'Routing rule reasoning requires a model that supports reasoning.';
  }

  for (const role of TASK_MODEL_ROLES) {
    if (role === 'coding') {
      continue;
    }

    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    const modelId = normalizedRoleModelIds[role];
    if (
      modelId !== undefined &&
      modelId !== null &&
      !knownModelIds.has(modelId)
    ) {
      fieldErrors[descriptor.settingsModelInputKey] =
        descriptor.invalidModelMessage;
    }
  }

  const modelManagedByEnv = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      return [role, isConfiguredEnvValue(process.env[descriptor.modelEnvVar])];
    }),
  ) as Record<TaskModelRole, boolean>;
  const reasoningManagedByEnv = Object.fromEntries(
    TASK_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      return [
        role,
        resolveEnvReasoningEffort(descriptor.reasoningEnvVar) !== null,
      ];
    }),
  ) as Record<TaskModelRole, boolean>;

  if (Object.keys(fieldErrors).length > 0) {
    return {
      success: false,
      fieldErrors,
    };
  }

  const persistedRuntimeModelConfig = await getDeploymentRuntimeModelConfig();
  const nextRuntimeModelConfig = Object.fromEntries(
    TASK_MODEL_ROLES.flatMap((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const modelId = normalizedRoleModelIds[role];
      const reasoningEffort = normalizedRoleReasoningEfforts[role];

      return [
        [
          descriptor.modelConfigKey,
          modelManagedByEnv[role] || modelId === undefined
            ? persistedRuntimeModelConfig[descriptor.modelConfigKey]
            : modelId,
        ],
        [
          descriptor.reasoningConfigKey,
          reasoningManagedByEnv[role] || reasoningEffort === undefined
            ? persistedRuntimeModelConfig[descriptor.reasoningConfigKey]
            : reasoningEffort,
        ],
      ];
    }),
  ) as DeploymentModelConfig;

  await db.transaction(async (tx) => {
    const [persisted] = await tx
      .select({
        taskModelSettings: deploymentSettings.taskModelSettings,
        modelFallbackConfig: deploymentSettings.modelFallbackConfig,
      })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
      .limit(1)
      .for('update');
    const taskModelSettings = normalizeTaskModelSettings({
      models,
      allowedModelIds,
      defaultModelId: normalizedDefaultModelId,
      codingModelRoutingRules:
        codingModelRoutingRules ??
        normalizeTaskModelSettings(persisted?.taskModelSettings ?? null)
          .codingModelRoutingRules,
      catalogSyncedModelIds: normalizeTaskModelSettings(
        persisted?.taskModelSettings ?? null,
      ).catalogSyncedModelIds,
    });
    const nextRuntimeModels = resolveRuntimeModelStatus({
      settingsDefaultModelId: taskModelSettings.defaultModelId,
      persisted: nextRuntimeModelConfig,
    });
    const nextModelFallbackConfig = pruneModelFallbackConfig(
      persisted?.modelFallbackConfig,
      (role, modelId) => {
        const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
        const activeModel =
          nextRuntimeModels[descriptor.runtimeStatusKey].effectiveModelId ??
          nextRuntimeModels.codingModel.effectiveModelId;
        return (
          taskModelSettings.allowedModelIds.includes(modelId) &&
          modelId !== activeModel
        );
      },
    );

    await tx
      .insert(deploymentSettings)
      .values({
        id: DEFAULT_DEPLOYMENT_ID,
        taskModelSettings,
        runtimeModelConfig: nextRuntimeModelConfig,
        modelFallbackConfig: nextModelFallbackConfig,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: deploymentSettings.id,
        set: {
          taskModelSettings,
          runtimeModelConfig: nextRuntimeModelConfig,
          modelFallbackConfig: nextModelFallbackConfig,
          updatedAt: new Date(),
        },
      });
  });

  return {
    success: true,
    settings: await getTaskModelSettingsCommand(auth),
  };
}

type OpenRouterModelLookupResponse = {
  data?: {
    id?: string;
    name?: string;
    context_length?: number;
    architecture?: {
      input_modalities?: string[];
    };
    pricing?: {
      prompt?: string;
      completion?: string;
    };
    supported_parameters?: string[];
  };
};

const OPENROUTER_MODALITY_ALIASES: Record<string, TaskModelInputType> = {
  text: 'text',
  image: 'image',
  video: 'video',
  audio: 'sound',
  sound: 'sound',
  pdf: 'pdf',
  file: 'pdf',
};

function parseOpenRouterPrice(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

const OPENROUTER_INPUT_TYPE_ORDER: TaskModelInputType[] = [
  'text',
  'image',
  'video',
  'sound',
  'pdf',
];

function extractOpenRouterMetadata(
  payload: OpenRouterModelLookupResponse,
  refreshedAt: string,
): TaskModelMetadata | null {
  const data = payload.data;
  if (!data) {
    return null;
  }
  const contextWindow =
    typeof data.context_length === 'number' && data.context_length > 0
      ? data.context_length
      : null;
  const rawInputModalities = data.architecture?.input_modalities;
  const mappedModalities = rawInputModalities?.length
    ? new Set(
        rawInputModalities
          .map((m) => OPENROUTER_MODALITY_ALIASES[m.toLowerCase()])
          .filter((v): v is TaskModelInputType => Boolean(v)),
      )
    : null;
  const inputTypes = mappedModalities
    ? OPENROUTER_INPUT_TYPE_ORDER.filter((type) => mappedModalities.has(type))
    : null;
  const inputPricePerToken = parseOpenRouterPrice(data.pricing?.prompt);
  const outputPricePerToken = parseOpenRouterPrice(data.pricing?.completion);
  const supportsReasoning = Array.isArray(data.supported_parameters)
    ? data.supported_parameters.includes('reasoning')
    : null;
  if (
    contextWindow === null &&
    inputTypes === null &&
    inputPricePerToken === null &&
    outputPricePerToken === null &&
    supportsReasoning === null
  ) {
    return null;
  }
  return {
    contextWindow,
    inputTypes,
    inputPricePerToken,
    outputPricePerToken,
    lastRefreshedAt: refreshedAt,
    ...(supportsReasoning !== null ? { supportsReasoning } : {}),
  };
}

export async function discoverProviderModelsCommand(
  auth: UserAuthSuccess,
  input: { provider: LocalTaskModelProviderId } & LocalProviderConnectionInput,
) {
  assertAdmin(auth);
  return discoverProviderModels(input);
}

export async function qualifyProviderModelCommand(
  auth: UserAuthSuccess,
  input: {
    provider: LocalTaskModelProviderId;
    modelId: string;
  } & LocalProviderConnectionInput,
) {
  assertAdmin(auth);
  return qualifyProviderModel(input);
}

async function lookupModelFromModelsDevCatalog(
  modelId: string,
): Promise<TaskModelLookupResult> {
  const catalog = await fetchModelsDevCatalog(
    AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
  );

  if (!catalog) {
    return { modelId, displayName: null, family: null, metadata: null };
  }

  const lookup = lookupModelMetadataFromCatalog(catalog, modelId);
  const hasMetadata = Object.keys(lookup.metadata ?? {}).length > 0;
  const metadata = hasMetadata ? mergeMetadata(null, lookup.metadata) : null;

  if (metadata) {
    metadata.lastRefreshedAt = new Date().toISOString();
  }

  if (!lookup.displayName) {
    return { modelId, displayName: null, family: null, metadata };
  }

  const model = buildTaskModelOption({
    id: modelId,
    displayName: lookup.displayName,
    metadata,
  });

  return {
    modelId: model.id,
    displayName: model.displayName,
    family: model.family,
    metadata: model.metadata ?? null,
  };
}

export async function lookupTaskModelCommand(
  auth: UserAuthSuccess,
  input: { modelId: string },
): Promise<TaskModelLookupResult> {
  assertAdmin(auth);

  const modelId = normalizeTaskModelId(input.modelId);

  if (isTaskModelIdDisabled(modelId)) {
    throw new Error('This direct model provider is currently disabled.');
  }

  const existingCatalogModel =
    TASK_MODEL_CATALOG.find((option) => option.id === modelId) ?? null;

  if (existingCatalogModel) {
    const catalogModel = existingCatalogModel as TaskModelOption;
    return {
      modelId: catalogModel.id,
      displayName: catalogModel.displayName,
      family: catalogModel.family,
      metadata: catalogModel.metadata ?? null,
    };
  }

  const localProvider = getLocalTaskModelProviderIdFromModelId(modelId);
  if (localProvider) {
    const discovery = await discoverProviderModelsCommand(auth, {
      provider: localProvider,
    });
    const discoveredModel = discovery.models.find(
      (model) => model.modelId === modelId,
    );

    return (
      discoveredModel ?? {
        modelId,
        displayName: null,
        family: null,
        metadata: null,
      }
    );
  }

  const roomoteUpstreamSlug = rebaseRoomoteModelIdToUpstream(modelId);
  const roomoteInferenceModel = roomoteUpstreamSlug !== null;
  const openRouterLookupModelId = roomoteInferenceModel
    ? `openrouter/${roomoteUpstreamSlug}`
    : modelId;

  if (!openRouterLookupModelId.startsWith('openrouter/')) {
    return lookupModelFromModelsDevCatalog(modelId);
  }

  const openRouterKey = await resolveModelProviderEnvValue(
    roomoteInferenceModel
      ? ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME
      : 'OPENROUTER_API_KEY',
  );

  if (!openRouterKey) {
    return {
      modelId,
      displayName: null,
      family: null,
      metadata: null,
    };
  }

  const openRouterModelSlug = openRouterLookupModelId.slice(
    'openrouter/'.length,
  );
  const [openRouterAuthor, ...openRouterSlugParts] =
    openRouterModelSlug.split('/');
  const openRouterSlug = openRouterSlugParts.join('/');

  if (!openRouterAuthor || !openRouterSlug) {
    return {
      modelId,
      displayName: null,
      family: null,
      metadata: null,
    };
  }

  const lookupUrl = `https://openrouter.ai/api/v1/model/${encodeURIComponent(openRouterAuthor)}/${encodeURIComponent(openRouterSlug)}`;

  try {
    console.info('[lookupTaskModelCommand] Looking up model', {
      provider: 'openrouter',
      modelSlug: openRouterModelSlug,
      extractedProviderSlug: openRouterAuthor,
      extractedModelSlug: openRouterSlug,
      method: 'GET',
      url: lookupUrl,
    });

    const response = await fetch(lookupUrl, {
      headers: {
        Authorization: `Bearer ${openRouterKey}`,
      },
      signal: AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        modelId,
        displayName: null,
        family: null,
        metadata: null,
      };
    }

    const payload = (await response.json()) as OpenRouterModelLookupResponse;
    const displayName = payload.data?.name?.trim() || null;
    const metadata = extractOpenRouterMetadata(
      payload,
      new Date().toISOString(),
    );

    if (!displayName) {
      return {
        modelId,
        displayName: null,
        family: null,
        metadata,
      };
    }

    const model = buildTaskModelOption({
      id: modelId,
      displayName,
      metadata,
    });

    return {
      modelId: model.id,
      displayName: model.displayName,
      family: model.family,
      metadata: model.metadata ?? null,
    };
  } catch {
    return {
      modelId,
      displayName: null,
      family: null,
      metadata: null,
    };
  }
}

export async function suggestTaskModelsCommand(
  auth: UserAuthSuccess,
  input: { providerId: SetupModelProviderId; query: string },
): Promise<TaskModelSuggestionResult> {
  assertAdmin(auth);

  const provider = getSetupModelProvider(input.providerId);
  const query = input.query.trim();

  if (query.length < 1) {
    return { suggestions: [] };
  }

  const providerPrefix = `${getSetupProviderTaskModelPrefix(provider.id)}/`;
  const providerModelId = `${providerPrefix}${query}`;

  if (TASK_MODEL_CATALOG.some((model) => model.id === providerModelId)) {
    return { suggestions: [] };
  }

  const catalog = await fetchModelsDevCatalog(
    AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
  );

  if (!catalog) {
    return { suggestions: [] };
  }

  const catalogProviderId = getSetupProviderTaskModelPrefix(provider.id);

  return {
    suggestions: suggestModelsFromCatalog({
      catalog,
      providerId: catalogProviderId,
      query,
      limit: 8,
    }),
  };
}

export async function refreshTaskModelMetadataCommand(
  auth: UserAuthSuccess,
): Promise<
  | { success: true; settings: TaskModelSettingsResult }
  | { success: false; error: string }
> {
  assertAdmin(auth);

  const [persistedSettings, persistedRuntimeModelConfig] = await Promise.all([
    getDeploymentTaskModelSettings(),
    getDeploymentRuntimeModelConfig(),
  ]);

  let currentModels: TaskModelOption[] = getTaskModelCatalog(persistedSettings);
  let allowedModelIds = persistedSettings.allowedModelIds;
  let defaultModelId = persistedSettings.defaultModelId;

  if (currentModels.length === 0) {
    currentModels = getTaskModelCatalog(null);
    allowedModelIds = [...currentModels.map((model) => model.id)];
    defaultModelId = currentModels[0]?.id ?? '';
  }

  if (currentModels.length === 0) {
    return { success: false, error: 'No models to refresh.' };
  }

  const catalog = await fetchModelsDevCatalog(
    AbortSignal.timeout(MODEL_METADATA_FETCH_TIMEOUT_MS),
    { forceRefresh: true },
  );
  if (!catalog) {
    return {
      success: false,
      error: 'Failed to fetch model metadata from models.dev.',
    };
  }

  let catalogSyncedModelIds = persistedSettings.catalogSyncedModelIds;

  if (await isXaiTaskProviderConnected()) {
    const updates = collectXaiCatalogModelUpdates({
      xaiModels: listXaiChatModelsFromCatalog(catalog),
      models: currentModels,
      syncedModelIds: catalogSyncedModelIds,
    });

    currentModels.push(...updates.addedModels);
    allowedModelIds.push(...updates.addedModels.map((model) => model.id));
    catalogSyncedModelIds = updates.syncedModelIds;
  }

  const refreshedAt = new Date().toISOString();
  const refreshedModels: TaskModelOption[] = currentModels.map((model) => {
    const lookup = lookupModelMetadataFromCatalog(catalog, model.id);
    const hadMetadata = Object.keys(lookup.metadata ?? {}).length > 0;

    if (!hadMetadata) {
      return model;
    }

    const nextMetadata = mergeMetadata(model.metadata ?? null, lookup.metadata);
    nextMetadata.lastRefreshedAt = refreshedAt;
    return buildTaskModelOption({
      id: model.id,
      displayName: model.displayName,
      family: model.family,
      metadata: nextMetadata,
    });
  });

  const taskModelSettings = normalizeTaskModelSettings({
    ...persistedSettings,
    models: refreshedModels,
    allowedModelIds,
    defaultModelId,
    catalogSyncedModelIds,
  });

  await db
    .insert(deploymentSettings)
    .values({
      id: DEFAULT_DEPLOYMENT_ID,
      taskModelSettings,
      runtimeModelConfig: persistedRuntimeModelConfig,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: {
        taskModelSettings,
        updatedAt: new Date(),
      },
    });

  const settings = await getTaskModelSettingsCommand(auth);
  return { success: true, settings };
}
