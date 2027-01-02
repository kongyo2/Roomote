import {
  AMAZON_BEDROCK_OPENCODE_PROVIDER_ID,
  BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID,
  BEDROCK_MANTLE_OPENCODE_PROVIDER_ID,
  DEFAULT_BEDROCK_MANTLE_REGION,
  INFERENCE_GATEWAY_REGION_PATTERN,
} from './inference-gateway';

type RuntimeEnv = Readonly<Record<string, string | undefined>>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function resolveBedrockRegion(runtimeEnv: RuntimeEnv): string {
  const region = runtimeEnv.AWS_REGION?.trim() || DEFAULT_BEDROCK_MANTLE_REGION;

  if (!INFERENCE_GATEWAY_REGION_PATTERN.test(region)) {
    throw new Error(
      `AWS_REGION must be a valid AWS region for Amazon Bedrock. Received "${region}".`,
    );
  }

  return region;
}

function collectModelIdsForPrefix(
  modelIds: Array<string | undefined>,
  providerId: string,
): string[] {
  const prefix = `${providerId}/`;

  return [
    ...new Set(
      modelIds.flatMap((modelId) => {
        const normalized = modelId?.trim();

        return normalized?.startsWith(prefix)
          ? [normalized.slice(prefix.length)]
          : [];
      }),
    ),
  ];
}

export function toBedrockMantleRuntimeModelId(modelId: string): string {
  const mantlePrefix = `${BEDROCK_MANTLE_OPENCODE_PROVIDER_ID}/openai.`;
  const nativePrefix = `${AMAZON_BEDROCK_OPENCODE_PROVIDER_ID}/openai.`;

  if (modelId.startsWith(mantlePrefix)) {
    return `${BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID}/${modelId.slice(
      BEDROCK_MANTLE_OPENCODE_PROVIDER_ID.length + 1,
    )}`;
  }

  if (modelId.startsWith(nativePrefix)) {
    return `${BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID}/${modelId.slice(
      AMAZON_BEDROCK_OPENCODE_PROVIDER_ID.length + 1,
    )}`;
  }

  return modelId;
}

export function mergeBedrockMantleProviderConfig(
  providerConfig: Record<string, unknown>,
  runtimeEnv: RuntimeEnv,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  const mantleModelIds = collectModelIdsForPrefix(
    modelIds,
    BEDROCK_MANTLE_OPENCODE_PROVIDER_ID,
  );

  if (mantleModelIds.length === 0) {
    return providerConfig;
  }

  const region = resolveBedrockRegion(runtimeEnv);
  const existingProvider = asRecord(
    providerConfig[BEDROCK_MANTLE_OPENCODE_PROVIDER_ID],
  );
  const existingOptions = asRecord(existingProvider.options);
  const existingModels = asRecord(existingProvider.models);
  const models = Object.fromEntries(
    mantleModelIds.map((modelId) => [
      modelId,
      {
        name: modelId,
        ...asRecord(existingModels[modelId]),
      },
    ]),
  );

  return {
    ...providerConfig,
    [BEDROCK_MANTLE_OPENCODE_PROVIDER_ID]: {
      ...existingProvider,
      npm: '@ai-sdk/anthropic',
      name: 'Amazon Bedrock',
      options: {
        ...existingOptions,
        baseURL: `https://bedrock-mantle.${region}.api.aws/anthropic/v1`,
        apiKey: '{env:AWS_BEARER_TOKEN_BEDROCK}',
      },
      models: {
        ...existingModels,
        ...models,
      },
    },
  };
}

export function mergeBedrockMantleOpenAiProviderConfig(
  providerConfig: Record<string, unknown>,
  runtimeEnv: RuntimeEnv,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  const mantleModelIds = collectModelIdsForPrefix(
    modelIds,
    BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID,
  );

  if (mantleModelIds.length === 0) {
    return providerConfig;
  }

  const region = resolveBedrockRegion(runtimeEnv);
  const existingProvider = asRecord(
    providerConfig[BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID],
  );
  const existingOptions = asRecord(existingProvider.options);
  const existingModels = asRecord(existingProvider.models);

  return {
    ...providerConfig,
    [BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID]: {
      ...existingProvider,
      npm: '@ai-sdk/openai',
      name: 'Amazon Bedrock',
      options: {
        ...existingOptions,
        baseURL: `https://bedrock-mantle.${region}.api.aws/openai/v1`,
        apiKey: '{env:AWS_BEARER_TOKEN_BEDROCK}',
      },
      models: {
        ...existingModels,
        ...Object.fromEntries(
          mantleModelIds.map((modelId) => [
            modelId,
            {
              name: modelId,
              ...asRecord(existingModels[modelId]),
            },
          ]),
        ),
      },
    },
  };
}

export function mergeAmazonBedrockProviderConfig(
  providerConfig: Record<string, unknown>,
  runtimeEnv: RuntimeEnv,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  const bedrockModelIds = collectModelIdsForPrefix(
    modelIds,
    AMAZON_BEDROCK_OPENCODE_PROVIDER_ID,
  );

  if (bedrockModelIds.length === 0) {
    return providerConfig;
  }

  resolveBedrockRegion(runtimeEnv);

  const existingProvider = asRecord(
    providerConfig[AMAZON_BEDROCK_OPENCODE_PROVIDER_ID],
  );
  const existingOptions = asRecord(existingProvider.options);
  const existingModels = asRecord(existingProvider.models);

  return {
    ...providerConfig,
    [AMAZON_BEDROCK_OPENCODE_PROVIDER_ID]: {
      ...existingProvider,
      npm: '@ai-sdk/amazon-bedrock',
      name: 'Amazon Bedrock',
      options: {
        apiKey: '{env:AWS_BEARER_TOKEN_BEDROCK}',
        ...existingOptions,
      },
      models: {
        ...existingModels,
        ...Object.fromEntries(
          bedrockModelIds.map((modelId) => [
            modelId,
            {
              name: modelId,
              ...asRecord(existingModels[modelId]),
            },
          ]),
        ),
      },
    },
  };
}
