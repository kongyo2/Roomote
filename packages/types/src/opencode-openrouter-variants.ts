import { splitTaskModelId } from './opencode-reasoning';

const OPENROUTER_PROVIDER_ID = 'openrouter';

const OPENROUTER_VARIANT_MODEL_ID_PATTERN =
  /^(?<base>[^:]+):(?<variant>[a-z0-9-]+)$/i;

const OPENROUTER_VARIANT_ROUTING_OPTIONS: Record<
  string,
  Record<string, unknown>
> = {
  nitro: { provider: { sort: 'throughput' } },
  floor: { provider: { sort: 'price' } },
};

export interface OpenRouterVariantModelAlias {
  baseModel: string;
  baseModelID: string;
  variantModelID: string;
  routingOptions?: Record<string, unknown>;
}

export function resolveOpenRouterVariantModelAlias(
  modelId: string,
): OpenRouterVariantModelAlias | null {
  const selection = splitTaskModelId(modelId);

  if (!selection || selection.providerID !== OPENROUTER_PROVIDER_ID) {
    return null;
  }

  const groups = OPENROUTER_VARIANT_MODEL_ID_PATTERN.exec(
    selection.modelID,
  )?.groups;

  if (!groups?.base || !groups.variant) {
    return null;
  }

  const routingOptions =
    OPENROUTER_VARIANT_ROUTING_OPTIONS[groups.variant.toLowerCase()];

  return {
    baseModel: `${OPENROUTER_PROVIDER_ID}/${groups.base}`,
    baseModelID: groups.base,
    variantModelID: selection.modelID,
    ...(routingOptions ? { routingOptions } : {}),
  };
}

export function collectOpenRouterVariantModelAlias(
  aliases: Map<string, OpenRouterVariantModelAlias>,
  modelId: string,
): string {
  const alias = resolveOpenRouterVariantModelAlias(modelId);

  if (!alias) {
    return modelId;
  }

  if (!aliases.has(alias.baseModelID)) {
    aliases.set(alias.baseModelID, alias);
  }

  return alias.baseModel;
}

export function mergeOpenRouterVariantAliasModels(
  providerConfig: Record<string, unknown>,
  aliases: Map<string, OpenRouterVariantModelAlias>,
): Record<string, unknown> {
  if (aliases.size === 0) {
    return providerConfig;
  }

  const providerEntry = asRecord(providerConfig[OPENROUTER_PROVIDER_ID]);
  const models = asRecord(providerEntry.models);

  for (const alias of aliases.values()) {
    const existing = asRecord(models[alias.baseModelID]);

    models[alias.baseModelID] = alias.routingOptions
      ? {
          ...existing,
          options: { ...asRecord(existing.options), ...alias.routingOptions },
        }
      : { ...existing, id: alias.variantModelID };
  }

  return {
    ...providerConfig,
    [OPENROUTER_PROVIDER_ID]: {
      ...providerEntry,
      models,
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}
