import { getInferenceGatewayProvider } from './inference-gateway';

const CATALOG_CREDENTIAL_PROVIDER_IDS = [
  'zai',
  'zai-coding-plan',
  'opencode-go',
  'azure-cognitive-services',
  'google',
] as const;

type RuntimeEnv = Readonly<Record<string, string | undefined>>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function resolveRegionalBaseUrl(
  providerId: string,
  runtimeEnv: RuntimeEnv,
): string | undefined {
  const region = getInferenceGatewayProvider(providerId)?.region;
  const baseUrls = region?.baseUrls;
  if (!region || !baseUrls) return undefined;

  const configured = runtimeEnv[region.envVarName]?.trim().toLowerCase();
  const selected = configured && configured in baseUrls ? configured : null;
  return selected && selected !== region.default
    ? baseUrls[selected]
    : undefined;
}

function resolveApiKeyEnvVarName(
  providerId: string,
  runtimeEnv: RuntimeEnv,
): string | undefined {
  const envVarNames =
    getInferenceGatewayProvider(providerId)?.envVarNames ?? [];
  return envVarNames.length === 1
    ? envVarNames[0]
    : envVarNames.find((name) => runtimeEnv[name]?.trim());
}

export function mergeCatalogProviderCredentialConfig(
  providerConfig: Record<string, unknown>,
  runtimeEnv: RuntimeEnv,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  let merged = providerConfig;

  for (const providerId of CATALOG_CREDENTIAL_PROVIDER_IDS) {
    const prefix = `${providerId}/`;
    if (!modelIds.some((modelId) => modelId?.trim().startsWith(prefix))) {
      continue;
    }

    const apiKeyEnvVarName = resolveApiKeyEnvVarName(providerId, runtimeEnv);
    if (!apiKeyEnvVarName) continue;

    const existingProvider = asRecord(merged[providerId]);
    const baseURL = resolveRegionalBaseUrl(providerId, runtimeEnv);

    merged = {
      ...merged,
      [providerId]: {
        ...existingProvider,
        options: {
          apiKey: `{env:${apiKeyEnvVarName}}`,
          ...(baseURL ? { baseURL } : {}),
          ...asRecord(existingProvider.options),
        },
      },
    };
  }

  return merged;
}
