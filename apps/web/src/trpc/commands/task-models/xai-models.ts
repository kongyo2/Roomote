import {
  db,
  deploymentSettings,
  eq,
  isXaiSubscriptionConnected,
} from '@roomote/db/server';
import {
  buildTaskModelOption,
  normalizeTaskModelId,
  normalizeTaskModelSettings,
  type TaskModelOption,
} from '@roomote/types';

import { getPersistedEnvironmentVariableNames } from '../environment-variables';
import { collectConnectedTaskModelProviderIds } from './auto-add-models';
import {
  fetchModelsDevCatalog,
  listXaiChatModelsFromCatalog,
} from './models-dev';

const DEFAULT_DEPLOYMENT_ID = 'default';
const XAI_SYNC_CATALOG_FETCH_TIMEOUT_MS = 3_000;

export async function isXaiTaskProviderConnected(): Promise<boolean> {
  const [xaiSubscriptionConnected, persistedEnvVarNames] = await Promise.all([
    isXaiSubscriptionConnected(),
    getPersistedEnvironmentVariableNames(),
  ]);
  const connectedProviderIds = collectConnectedTaskModelProviderIds({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    chatgptConnected: false,
    xaiSubscriptionConnected,
  });

  return (
    connectedProviderIds.has('xai') ||
    connectedProviderIds.has('xai-subscription')
  );
}

export function collectXaiCatalogModelUpdates(options: {
  xaiModels: ReadonlyArray<{
    id: string;
    displayName: string;
    family: string;
  }>;
  models: readonly TaskModelOption[];
  syncedModelIds: readonly string[] | undefined;
}): {
  addedModels: TaskModelOption[];
  syncedModelIds: string[];
  changed: boolean;
} {
  const existingModelIds = new Set(options.models.map((model) => model.id));
  const previouslySyncedIds =
    options.syncedModelIds === undefined || options.syncedModelIds.length === 0
      ? null
      : new Set(options.syncedModelIds.map(normalizeTaskModelId));
  const syncedIds = new Set(previouslySyncedIds ?? []);
  const addedModels: TaskModelOption[] = [];

  for (const model of options.xaiModels) {
    const modelId = normalizeTaskModelId(model.id);
    syncedIds.add(modelId);

    if (
      previouslySyncedIds === null ||
      existingModelIds.has(modelId) ||
      previouslySyncedIds.has(modelId)
    ) {
      continue;
    }

    existingModelIds.add(modelId);
    addedModels.push(
      buildTaskModelOption({
        id: modelId,
        displayName: model.displayName,
        family: model.family,
      }),
    );
  }

  return {
    addedModels,
    syncedModelIds: [...syncedIds],
    changed:
      addedModels.length > 0 ||
      syncedIds.size !== (previouslySyncedIds?.size ?? 0),
  };
}

export async function syncConnectedXaiTaskModels(): Promise<number> {
  try {
    if (!(await isXaiTaskProviderConnected())) {
      return 0;
    }

    const catalog = await fetchModelsDevCatalog(
      AbortSignal.timeout(XAI_SYNC_CATALOG_FETCH_TIMEOUT_MS),
    );

    if (!catalog) {
      return 0;
    }

    const xaiModels = listXaiChatModelsFromCatalog(catalog);

    if (xaiModels.length === 0) {
      return 0;
    }

    const [preview] = await db
      .select({ taskModelSettings: deploymentSettings.taskModelSettings })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
      .limit(1);

    if (preview?.taskModelSettings == null) {
      return 0;
    }

    const previewSettings = normalizeTaskModelSettings(
      preview.taskModelSettings,
    );

    if (
      !collectXaiCatalogModelUpdates({
        xaiModels,
        models: previewSettings.models ?? [],
        syncedModelIds: previewSettings.catalogSyncedModelIds,
      }).changed
    ) {
      return 0;
    }

    return await db.transaction(async (tx) => {
      const [persisted] = await tx
        .select({ taskModelSettings: deploymentSettings.taskModelSettings })
        .from(deploymentSettings)
        .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID))
        .limit(1)
        .for('update');

      if (persisted?.taskModelSettings == null) {
        return 0;
      }

      const current = normalizeTaskModelSettings(persisted.taskModelSettings);
      const updates = collectXaiCatalogModelUpdates({
        xaiModels,
        models: current.models ?? [],
        syncedModelIds: current.catalogSyncedModelIds,
      });

      if (!updates.changed) {
        return 0;
      }

      const taskModelSettings = normalizeTaskModelSettings({
        ...current,
        models: [...(current.models ?? []), ...updates.addedModels],
        allowedModelIds: [
          ...new Set([
            ...current.allowedModelIds,
            ...updates.addedModels.map((model) => model.id),
          ]),
        ],
        catalogSyncedModelIds: updates.syncedModelIds,
      });

      await tx
        .update(deploymentSettings)
        .set({
          taskModelSettings,
          updatedAt: new Date(),
        })
        .where(eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID));

      return updates.addedModels.length;
    });
  } catch (error) {
    console.error('Failed to sync Grok chat models from the live catalog:', {
      error,
    });
    return 0;
  }
}
