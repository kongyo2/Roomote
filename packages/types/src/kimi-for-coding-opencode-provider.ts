export const KIMI_FOR_CODING_OPENCODE_PROVIDER_ID = 'kimi-for-coding';

const KIMI_FOR_CODING_NPM_PACKAGE = '@ai-sdk/anthropic';
const KIMI_FOR_CODING_API_URL = 'https://api.kimi.com/coding/v1';
const KIMI_FOR_CODING_API_KEY_ENV_VAR_NAME = 'KIMI_API_KEY';

type KimiForCodingModelDefinition = {
  name: string;
  family: string;
  release_date: string;
  attachment: boolean;
  reasoning: boolean;
  temperature: boolean;
  tool_call: boolean;
  modalities: { input: string[]; output: string[] };
  limit: { context: number; output: number };
};

const KIMI_FOR_CODING_MODELS: Readonly<
  Record<string, KimiForCodingModelDefinition>
> = {
  'k3.1-pro': {
    name: 'Kimi K3.1 Pro',
    family: 'kimi-k3',
    release_date: '2026-10-23',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image', 'video'], output: ['text'] },
    limit: { context: 1_048_576, output: 131_072 },
  },
  'k3.1-pro-highspeed': {
    name: 'Kimi K3.1 Pro Highspeed',
    family: 'kimi-k3',
    release_date: '2026-10-23',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image', 'video'], output: ['text'] },
    limit: { context: 1_048_576, output: 131_072 },
  },
  k3: {
    name: 'Kimi K3',
    family: 'kimi-k3',
    release_date: '2026-07-16',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image', 'video'], output: ['text'] },
    limit: { context: 1_048_576, output: 131_072 },
  },
  'k3-256k': {
    name: 'Kimi K3-256K',
    family: 'kimi-k3',
    release_date: '2026-07-16',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image'], output: ['text'] },
    limit: { context: 262_144, output: 131_072 },
  },
  'kimi-for-coding': {
    name: 'Kimi for Coding',
    family: 'kimi-k2',
    release_date: '2026-09-11',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image', 'video'], output: ['text'] },
    limit: { context: 1_048_576, output: 32_768 },
  },
  'kimi-for-coding-highspeed': {
    name: 'Kimi for Coding HighSpeed',
    family: 'kimi-k2',
    release_date: '2026-06-12',
    attachment: true,
    reasoning: true,
    temperature: false,
    tool_call: true,
    modalities: { input: ['text', 'image', 'video'], output: ['text'] },
    limit: { context: 262_144, output: 32_768 },
  },
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function collectKimiForCodingModelIds(
  modelIds: Array<string | undefined>,
): string[] {
  const prefix = `${KIMI_FOR_CODING_OPENCODE_PROVIDER_ID}/`;

  return [
    ...new Set(
      modelIds.flatMap((modelId) => {
        const normalized = modelId?.trim();

        return normalized?.startsWith(prefix) &&
          normalized.length > prefix.length
          ? [normalized.slice(prefix.length)]
          : [];
      }),
    ),
  ];
}

export function mergeKimiForCodingProviderConfig(
  providerConfig: Record<string, unknown>,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  const selectedModelIds = collectKimiForCodingModelIds(modelIds);

  if (selectedModelIds.length === 0) {
    return providerConfig;
  }

  const existingProvider = asRecord(
    providerConfig[KIMI_FOR_CODING_OPENCODE_PROVIDER_ID],
  );
  const existingModels = asRecord(existingProvider.models);
  const registeredModelIds = [
    ...new Set([...Object.keys(KIMI_FOR_CODING_MODELS), ...selectedModelIds]),
  ];

  return {
    ...providerConfig,
    [KIMI_FOR_CODING_OPENCODE_PROVIDER_ID]: {
      npm: KIMI_FOR_CODING_NPM_PACKAGE,
      name: 'Kimi for Coding',
      api: KIMI_FOR_CODING_API_URL,
      env: [KIMI_FOR_CODING_API_KEY_ENV_VAR_NAME],
      ...existingProvider,
      models: {
        ...existingModels,
        ...Object.fromEntries(
          registeredModelIds.map((modelId) => [
            modelId,
            {
              ...(KIMI_FOR_CODING_MODELS[modelId] ?? { name: modelId }),
              ...asRecord(existingModels[modelId]),
            },
          ]),
        ),
      },
    },
  };
}
