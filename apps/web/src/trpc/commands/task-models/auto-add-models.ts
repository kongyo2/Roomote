import {
  SETUP_MODEL_PROVIDER_CATALOG,
  buildSetupModelStatus,
  buildTaskModelOption,
  getDefaultRecommendedModelPreset,
  getTaskModelCatalog,
  getTaskModelProviderId,
  isTaskModelIdDisabled,
  normalizeTaskModelId,
  normalizeTaskModelSettings,
  taskModelSettingsSchema,
  type SetupModelProviderDescriptor,
  type SuggestedTaskModel,
  type TaskModelOption,
  type TaskModelSettings,
} from '@roomote/types';

import { applyModelsDevMetadata, type ModelsDevCatalog } from './models-dev';

function deriveDisplayNameFromModelId(modelId: string): string {
  return modelId.split('/').at(-1) || modelId;
}

export function collectConnectedTaskModelProviderIds(options: {
  runtimeEnv: Partial<Record<string, string | undefined>>;
  persistedEnvVarNames: Iterable<string>;
  chatgptConnected: boolean;
  githubCopilotConnected?: boolean;
  xaiSubscriptionConnected?: boolean;
}): Set<string> {
  const status = buildSetupModelStatus({
    runtimeEnv: options.runtimeEnv,
    persistedEnvVarNames: options.persistedEnvVarNames,
    chatgptConnected: options.chatgptConnected,
    githubCopilotConnected: options.githubCopilotConnected,
    xaiSubscriptionConnected: options.xaiSubscriptionConnected,
  });

  const connectedProviderIds = new Set<string>([
    ...status.providers
      .filter(
        (provider) =>
          provider.runtimeApiKeySatisfied || provider.savedApiKeySatisfied,
      )
      .map((provider) => provider.id),
    ...(options.chatgptConnected ? ['openai'] : []),
    ...(options.xaiSubscriptionConnected ? ['xai'] : []),
  ]);

  if (connectedProviderIds.has('amazon-bedrock')) {
    connectedProviderIds.add('bedrock-mantle');
  }

  return connectedProviderIds;
}

export function appendRecommendedTaskModels(options: {
  models: readonly TaskModelOption[];
  connectedProviderIds: ReadonlySet<string>;
  metadataCatalog?: ModelsDevCatalog | null;
}): TaskModelOption[] {
  const modelIds = new Set(options.models.map((model) => model.id));
  const appendedModels: TaskModelOption[] = [];

  for (const provider of SETUP_MODEL_PROVIDER_CATALOG) {
    if (!options.connectedProviderIds.has(provider.id)) {
      continue;
    }

    for (const suggestion of provider.suggestedTaskModels) {
      const modelId = normalizeTaskModelId(suggestion.id);

      if (modelIds.has(modelId)) {
        continue;
      }

      const modelWithoutMetadata = buildTaskModelOption({
        id: modelId,
        displayName: suggestion.displayName,
        family: suggestion.family,
        metadata: null,
      });
      const model = options.metadataCatalog
        ? applyModelsDevMetadata(options.metadataCatalog, modelWithoutMetadata)
        : modelWithoutMetadata;

      modelIds.add(model.id);
      appendedModels.push(model);
    }
  }

  if (appendedModels.length === 0) {
    return [...options.models];
  }

  return sortTaskModelOptionsById([...options.models, ...appendedModels]);
}

export function appendSelectedTaskModels(options: {
  models: readonly TaskModelOption[];
  selectedModelIds: ReadonlySet<string>;
  connectedProviderIds: ReadonlySet<string>;
}): TaskModelOption[] {
  const modelIds = new Set(options.models.map((model) => model.id));
  const appendedModels: TaskModelOption[] = [];

  for (const selectedModelId of options.selectedModelIds) {
    const modelId = normalizeTaskModelId(selectedModelId);
    const providerId = getTaskModelProviderId(modelId);

    if (
      modelIds.has(modelId) ||
      isTaskModelIdDisabled(modelId) ||
      providerId === null ||
      !options.connectedProviderIds.has(providerId)
    ) {
      continue;
    }

    const model = buildTaskModelOption({
      id: modelId,
      displayName: deriveDisplayNameFromModelId(modelId),
    });

    modelIds.add(model.id);
    appendedModels.push(model);
  }

  if (appendedModels.length === 0) {
    return [...options.models];
  }

  return sortTaskModelOptionsById([...options.models, ...appendedModels]);
}

function sortTaskModelOptionsById(
  models: TaskModelOption[],
): TaskModelOption[] {
  return [...models].sort((left, right) =>
    left.id.localeCompare(right.id, undefined, {
      sensitivity: 'base',
      numeric: true,
    }),
  );
}

export function buildAutoAddedTaskModelSettings(options: {
  provider: SetupModelProviderDescriptor;
  persistedTaskModelSettings: unknown;
  connectedProviderIds: ReadonlySet<string>;
  metadataCatalog?: ModelsDevCatalog | null;
}): {
  taskModelSettings: TaskModelSettings;
  addedModels: TaskModelOption[];
} | null {
  if (options.provider.dynamicModels) {
    return null;
  }

  const parsed = taskModelSettingsSchema.safeParse(
    options.persistedTaskModelSettings,
  );
  const persisted = parsed.success ? parsed.data : null;
  const hasPersistedModels = (persisted?.models?.length ?? 0) > 0;

  const baseModels = hasPersistedModels
    ? getTaskModelCatalog(persisted)
    : getTaskModelCatalog(null).filter((model) => {
        const providerId = getTaskModelProviderId(model.id);
        return (
          providerId !== null && options.connectedProviderIds.has(providerId)
        );
      });

  const providerModelPrefixes = new Set(
    [
      options.provider.defaultRoomoteModel,
      ...options.provider.suggestedTaskModels.map(
        (suggestion) => suggestion.id,
      ),
    ]
      .map((modelId) => getTaskModelProviderId(normalizeTaskModelId(modelId)))
      .filter((prefix): prefix is string => prefix !== null),
  );

  if (
    baseModels.some((model) => {
      const prefix = getTaskModelProviderId(model.id);
      return prefix !== null && providerModelPrefixes.has(prefix);
    })
  ) {
    return null;
  }

  const suggestions: readonly SuggestedTaskModel[] =
    options.provider.suggestedTaskModels;

  const defaultPreset = getDefaultRecommendedModelPreset(options.provider);
  const defaultPresetModels = Object.values(defaultPreset.roles);
  const providerDefaultModelId = normalizeTaskModelId(
    defaultPreset.roles.coding?.modelId ?? options.provider.defaultRoomoteModel,
  );
  const candidates: SuggestedTaskModel[] = [
    ...suggestions,
    ...defaultPresetModels.map((role) => ({
      id: role.modelId,
      displayName: role.displayName ?? '',
      family: role.family,
    })),
    ...(suggestions.some(
      (suggestion) =>
        normalizeTaskModelId(suggestion.id) === providerDefaultModelId,
    )
      ? []
      : [{ id: providerDefaultModelId, displayName: '' }]),
  ];

  const modelsById = new Map(baseModels.map((model) => [model.id, model]));
  const addedModels: TaskModelOption[] = [];

  for (const candidate of candidates) {
    const modelId = normalizeTaskModelId(candidate.id);

    if (modelsById.has(modelId)) {
      continue;
    }

    const modelWithoutMetadata = buildTaskModelOption({
      id: modelId,
      displayName:
        candidate.displayName || deriveDisplayNameFromModelId(modelId),
      family: candidate.family,
    });
    const model = options.metadataCatalog
      ? applyModelsDevMetadata(options.metadataCatalog, modelWithoutMetadata)
      : modelWithoutMetadata;

    modelsById.set(model.id, model);
    addedModels.push(model);
  }

  if (addedModels.length === 0) {
    return null;
  }

  const models = [...modelsById.values()];
  const allowedModelIds = [
    ...new Set([
      ...(hasPersistedModels
        ? persisted!.allowedModelIds.map(normalizeTaskModelId)
        : baseModels.map((model) => model.id)),
      ...addedModels.map((model) => model.id),
    ]),
  ];

  const currentDefaultModelId = normalizeTaskModelSettings(
    options.persistedTaskModelSettings,
  ).defaultModelId;
  const keepCurrentDefault =
    modelsById.has(currentDefaultModelId) &&
    allowedModelIds.includes(currentDefaultModelId);

  const taskModelSettings = normalizeTaskModelSettings({
    models,
    allowedModelIds,
    defaultModelId: keepCurrentDefault
      ? currentDefaultModelId
      : modelsById.has(providerDefaultModelId)
        ? providerDefaultModelId
        : addedModels[0]!.id,
    catalogSyncedModelIds: persisted?.catalogSyncedModelIds,
    codingModelRoutingRules: persisted?.codingModelRoutingRules,
  });

  return { taskModelSettings, addedModels };
}
