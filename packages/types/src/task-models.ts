import { z } from 'zod';

import {
  OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS,
  mapRecommendedTaskModels,
} from './recommended-task-models';
import { isOpenAiCompatibleProviderId } from './openai-compatible-providers';

const TASK_MODEL_ID_PATTERN = /^[^/\s]+\/.+$/u;

export const ENABLED_DIRECT_TASK_MODEL_PROVIDER_IDS = [
  'vercel',
  'requesty',
  'baseten',
  'togetherai',
  'deepseek',
  'openai',
  'azure',
  'azure-cognitive-services',
  'anthropic',
  'moonshotai',
  'kimi-for-coding',
  'minimax',
  'opencode',
  'opencode-go',
  'amazon-bedrock',
  'google',
  'xai',
  'zai',
  'zai-coding-plan',
  'github-copilot',
  'openai-compatible',
  'litellm',
  'ollama',
  'vllm',
] as const;

export const DISABLED_TASK_MODEL_PROVIDER_IDS = [
  'google-vertex',
  'mistral',
] as const;

export const DIRECT_TASK_MODEL_PROVIDER_IDS = [
  ...ENABLED_DIRECT_TASK_MODEL_PROVIDER_IDS,
  ...DISABLED_TASK_MODEL_PROVIDER_IDS,
] as const;

const DIRECT_TASK_MODEL_PROVIDER_ID_SET = new Set<string>([
  ...DIRECT_TASK_MODEL_PROVIDER_IDS,
  'bedrock-mantle',
]);

const DISABLED_TASK_MODEL_PROVIDER_ID_SET = new Set<string>(
  DISABLED_TASK_MODEL_PROVIDER_IDS,
);

export const GATEWAY_TASK_MODEL_PROVIDER_IDS = [
  'openrouter',
  'vercel',
  'requesty',
  'baseten',
  'togetherai',
] as const;

export const TASK_MODEL_INPUT_TYPES = [
  'text',
  'image',
  'video',
  'sound',
  'pdf',
] as const;

export type TaskModelInputType = (typeof TASK_MODEL_INPUT_TYPES)[number];

export const taskModelMetadataSchema = z.object({
  contextWindow: z.number().int().positive().nullable(),
  inputTypes: z.array(z.enum(TASK_MODEL_INPUT_TYPES)).nullable(),
  inputPricePerToken: z.number().nonnegative().nullable(),
  outputPricePerToken: z.number().nonnegative().nullable(),
  lastRefreshedAt: z.string().datetime().nullable(),
  supportsReasoning: z.boolean().nullable().optional(),
  supportedReasoningEfforts: z
    .array(z.enum(['low', 'medium', 'high', 'xhigh', 'max']))
    .optional(),
});

export type TaskModelMetadata = z.infer<typeof taskModelMetadataSchema>;

export const taskModelOptionSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .regex(
      TASK_MODEL_ID_PATTERN,
      'Task model IDs must use provider/model format.',
    ),
  displayName: z.string().trim().min(1),
  family: z.string().trim().min(1),
  metadata: taskModelMetadataSchema.nullable().optional(),
});

export type TaskModelOption = z.infer<typeof taskModelOptionSchema>;

export const MAX_CODING_MODEL_ROUTING_RULES = 20;
export const MAX_CODING_MODEL_ROUTING_CONDITION_LENGTH = 500;

export const codingModelRoutingRuleSchema = z.object({
  modelId: z
    .string()
    .trim()
    .min(1)
    .regex(
      TASK_MODEL_ID_PATTERN,
      'Task model IDs must use provider/model format.',
    ),
  reasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
  condition: z
    .string()
    .trim()
    .min(1, 'Routing conditions cannot be empty.')
    .max(MAX_CODING_MODEL_ROUTING_CONDITION_LENGTH),
});

export type CodingModelRoutingRule = z.infer<
  typeof codingModelRoutingRuleSchema
>;

function sortTaskModelOptionsById<T extends { id: string }>(models: T[]): T[] {
  return [...models].sort((left, right) =>
    left.id.localeCompare(right.id, undefined, {
      sensitivity: 'base',
      numeric: true,
    }),
  );
}

export const TASK_MODEL_CATALOG: readonly TaskModelOption[] =
  mapRecommendedTaskModels(OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS);

export const DEFAULT_TASK_MODEL_ID = 'openrouter/openai/gpt-5.6-luna';
const LEGACY_DEFAULT_TASK_MODEL_ID = 'roomote-model-default';

const TASK_MODEL_CATALOG_BY_ID = new Map<string, TaskModelOption>(
  TASK_MODEL_CATALOG.map((option) => [option.id, option]),
);

const TASK_MODEL_FAMILY_ALIASES = {
  Fable: ['fable'],
  Haiku: ['haiku'],
  Sonnet: ['sonnet'],
  Opus: ['opus'],
  GPT: ['gpt'],
  Gemini: ['gemini'],
  GLM: ['glm'],
  MiMo: ['mimo'],
  Minimax: ['minimax'],
  Kimi: ['kimi'],
  DeepSeek: ['deepseek'],
  Qwen: ['qwen'],
  Grok: ['grok'],
} as const satisfies Record<string, readonly string[]>;

export const taskModelSettingsSchema = z.object({
  models: z.array(taskModelOptionSchema).optional(),
  allowedModelIds: z.array(z.string().trim().min(1)),
  defaultModelId: z.string().trim().min(1),
  codingModelRoutingRules: z
    .array(codingModelRoutingRuleSchema)
    .max(MAX_CODING_MODEL_ROUTING_RULES)
    .optional(),
  catalogSyncedModelIds: z.array(z.string().trim().min(1)).optional(),
});

export type TaskModelSettings = z.infer<typeof taskModelSettingsSchema>;

export const DEFAULT_TASK_MODEL_SETTINGS: TaskModelSettings = {
  models: sortTaskModelOptionsById([...TASK_MODEL_CATALOG]),
  allowedModelIds: sortTaskModelOptionsById([...TASK_MODEL_CATALOG]).map(
    (option) => option.id,
  ),
  defaultModelId: DEFAULT_TASK_MODEL_ID,
};

function getFallbackTaskModelFamily(
  modelId: string,
  displayName?: string,
): string {
  const displayNameToken = displayName?.trim().match(/[A-Za-z0-9]+/u)?.[0];

  if (displayNameToken) {
    return displayNameToken;
  }

  const modelSuffix = modelId.split('/').at(-1) ?? modelId;
  const [familyToken] =
    modelSuffix.match(/[a-z0-9]+/giu)?.filter(Boolean) ?? [];

  if (!familyToken) {
    return 'Custom';
  }

  return familyToken.charAt(0).toUpperCase() + familyToken.slice(1);
}

export function getTaskModelProviderId(modelId: string): string | null {
  const [providerId] = modelId.trim().split('/');
  return providerId || null;
}

export function isTaskModelIdDisabled(modelId: string): boolean {
  const providerId = getTaskModelProviderId(modelId);

  return providerId
    ? DISABLED_TASK_MODEL_PROVIDER_ID_SET.has(providerId)
    : false;
}

const TASK_MODEL_ID_ALIASES: Readonly<Record<string, string>> = {
  'opencode/deepseek-v4-flash-0731': 'opencode/deepseek-v4-flash',
  'kimi-for-coding/k2p7': 'kimi-for-coding/kimi-for-coding',
  'vercel/xai/grok-4.6': 'vercel/spacexai/grok-4.6',
  'vercel/deepseek/deepseek-v4.1-flash-beta':
    'vercel/deepseek/deepseek-v4.1-flash',
  'requesty/claude-fable-5-1': 'requesty/claude-fable-5.1',
  'requesty/vertex/gemini-3.8-flash': 'requesty/gemini-3.8-flash',
  'opencode-go/deepseek-flash': 'opencode-go/deepseek-v4.1-flash',
  'openrouter/qwen/qwen3.8-max': 'openrouter/qwen/qwen3.8-max-0902',
  'zai-coding-plan/glm-5v-turbo': 'zai-coding-plan/glm-5.3-flash',
};

export function resolveTaskModelIdAlias(modelId: string): string {
  return TASK_MODEL_ID_ALIASES[modelId] ?? modelId;
}

export function normalizeTaskModelId(modelId: string): string {
  const trimmedModelId = resolveTaskModelIdAlias(modelId.trim());

  if (
    trimmedModelId &&
    !trimmedModelId.startsWith('openrouter/') &&
    trimmedModelId.split('/').length === 2 &&
    !DIRECT_TASK_MODEL_PROVIDER_ID_SET.has(trimmedModelId.split('/')[0]!) &&
    !isOpenAiCompatibleProviderId(trimmedModelId.split('/')[0]!)
  ) {
    return `openrouter/${trimmedModelId}`;
  }

  return trimmedModelId;
}

export function applyImplicitLiteLlmModelPrefix(
  modelId: string,
  isLiteLlmConfigured: boolean,
): string {
  const trimmedModelId = modelId.trim();

  if (!trimmedModelId || !isLiteLlmConfigured || trimmedModelId.includes('/')) {
    return trimmedModelId;
  }

  return `litellm/${trimmedModelId}`;
}

export function buildTaskModelOption(input: {
  id: string;
  displayName: string;
  family?: string | null | undefined;
  metadata?: TaskModelMetadata | null | undefined;
}): TaskModelOption {
  const normalizedId = normalizeTaskModelId(input.id);
  const normalizedDisplayName = input.displayName.trim();
  const normalizedFamily = input.family?.trim();

  const option: {
    id: string;
    displayName: string;
    family: string;
    metadata?: TaskModelMetadata | null;
  } = {
    id: normalizedId,
    displayName: normalizedDisplayName,
    family:
      normalizedFamily && normalizedFamily.length > 0
        ? normalizedFamily
        : getFallbackTaskModelFamily(normalizedId, normalizedDisplayName),
  };

  if (input.metadata !== undefined) {
    option.metadata = input.metadata ?? null;
  }

  return taskModelOptionSchema.parse(option);
}

function normalizeTaskModelCatalog(
  models: readonly TaskModelOption[] | undefined,
): TaskModelOption[] {
  const sourceModels = models?.length
    ? models
    : (DEFAULT_TASK_MODEL_SETTINGS.models ?? TASK_MODEL_CATALOG);
  const byId = new Map<string, TaskModelOption>();

  for (const model of sourceModels) {
    const normalizedModel = buildTaskModelOption(model);

    if (isTaskModelIdDisabled(normalizedModel.id)) {
      continue;
    }

    byId.set(normalizedModel.id, normalizedModel);
  }

  const normalizedModels = sortTaskModelOptionsById([...byId.values()]);

  return normalizedModels.length > 0
    ? normalizedModels
    : sortTaskModelOptionsById([...TASK_MODEL_CATALOG]);
}

export function getTaskModelCatalog(
  settings: TaskModelSettings | null | undefined,
): TaskModelOption[] {
  return normalizeTaskModelSettings(settings).models ?? [];
}

function normalizeTaskModelMatchText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function getNormalizedPhraseMatchIndex(
  haystack: string,
  phrase: string,
): number | undefined {
  if (!haystack || !phrase) {
    return undefined;
  }

  const match = new RegExp(`(^| )${escapeRegExp(phrase)}(?=$| )`, 'u').exec(
    haystack,
  );

  if (!match) {
    return undefined;
  }

  return match.index + (match[1]?.length ?? 0);
}

function normalizedTextContainsPhrase(
  haystack: string,
  phrase: string,
): boolean {
  return getNormalizedPhraseMatchIndex(haystack, phrase) !== undefined;
}

function hasTaskModelFamilyIntent(
  normalizedText: string,
  family: string,
): boolean {
  const normalizedFamily = normalizeTaskModelMatchText(family);

  if (!normalizedFamily) {
    return false;
  }

  if (normalizedText === normalizedFamily) {
    return true;
  }

  return [
    `use ${normalizedFamily}`,
    `with ${normalizedFamily}`,
    `go with ${normalizedFamily}`,
    `choose ${normalizedFamily}`,
    `pick ${normalizedFamily}`,
    `select ${normalizedFamily}`,
    `prefer ${normalizedFamily}`,
    `using ${normalizedFamily}`,
    `run on ${normalizedFamily}`,
    `${normalizedFamily} please`,
    `${normalizedFamily} for this`,
    `${normalizedFamily} for this one`,
    `${normalizedFamily} thanks`,
    `${normalizedFamily} thank you`,
  ].some((phrase) => normalizedTextContainsPhrase(normalizedText, phrase));
}

function getNormalizedTaskModelSearchTerms(option: TaskModelOption): string[] {
  const openRouterSuffix = option.id.startsWith('openrouter/')
    ? option.id.slice('openrouter/'.length)
    : option.id;

  return [option.displayName, option.id, openRouterSuffix].map(
    normalizeTaskModelMatchText,
  );
}

function getTaskModelFamilyAliases(family: string): readonly string[] {
  return (
    TASK_MODEL_FAMILY_ALIASES[
      family as keyof typeof TASK_MODEL_FAMILY_ALIASES
    ] ?? [family]
  );
}

export function getTaskModelOptionById(
  modelId: string | null | undefined,
  settings?: TaskModelSettings | null | undefined,
): TaskModelOption | undefined {
  if (!modelId) {
    return undefined;
  }

  const normalizedModelId = normalizeTaskModelId(modelId);

  if (!settings) {
    return TASK_MODEL_CATALOG_BY_ID.get(normalizedModelId);
  }

  return getTaskModelCatalog(settings).find(
    (option) => option.id === normalizedModelId,
  );
}

export function getTaskModelDisplayName(
  modelId: string,
  settings?: TaskModelSettings | null | undefined,
): string {
  if (modelId === LEGACY_DEFAULT_TASK_MODEL_ID) {
    return 'Default model (legacy)';
  }

  return getTaskModelOptionById(modelId, settings)?.displayName ?? modelId;
}

export function normalizeTaskModelSettings(value: unknown): TaskModelSettings {
  const parsed = taskModelSettingsSchema.safeParse(value);
  const models = normalizeTaskModelCatalog(
    parsed.success ? parsed.data.models : undefined,
  );
  const modelIds = new Set(models.map((model) => model.id));
  const allowedModelIds = [
    ...new Set(
      (parsed.success
        ? parsed.data.allowedModelIds
        : DEFAULT_TASK_MODEL_SETTINGS.allowedModelIds
      )
        .map(normalizeTaskModelId)
        .filter((modelId) => modelIds.has(modelId)),
    ),
  ];

  const nextAllowedModelIds =
    allowedModelIds.length > 0
      ? allowedModelIds
      : models.length > 0
        ? [models[0]!.id]
        : [...DEFAULT_TASK_MODEL_SETTINGS.allowedModelIds];

  const requestedDefaultModelId = parsed.success
    ? normalizeTaskModelId(parsed.data.defaultModelId)
    : DEFAULT_TASK_MODEL_SETTINGS.defaultModelId;
  const defaultModelId = nextAllowedModelIds.includes(requestedDefaultModelId)
    ? requestedDefaultModelId
    : (nextAllowedModelIds[0] ?? DEFAULT_TASK_MODEL_SETTINGS.defaultModelId);
  const codingModelRoutingRules = parsed.success
    ? (parsed.data.codingModelRoutingRules?.flatMap((rule) => {
        const modelId = normalizeTaskModelId(rule.modelId);
        const model = models.find((candidate) => candidate.id === modelId);

        if (!model || !nextAllowedModelIds.includes(modelId)) {
          return [];
        }

        return [
          {
            modelId,
            reasoningEffort: rule.reasoningEffort,
            condition: rule.condition,
          },
        ];
      }) ?? [])
    : [];

  const catalogSyncedModelIds =
    parsed.success && parsed.data.catalogSyncedModelIds?.length
      ? [
          ...new Set(
            parsed.data.catalogSyncedModelIds.map(normalizeTaskModelId),
          ),
        ]
      : undefined;

  return {
    models,
    allowedModelIds: nextAllowedModelIds,
    defaultModelId,
    ...(codingModelRoutingRules.length > 0 ? { codingModelRoutingRules } : {}),
    ...(catalogSyncedModelIds ? { catalogSyncedModelIds } : {}),
  };
}

export function getEnabledTaskModels(
  settings: TaskModelSettings | null | undefined,
): TaskModelOption[] {
  const normalized = normalizeTaskModelSettings(settings);

  return normalized.allowedModelIds
    .map((modelId) => getTaskModelOptionById(modelId, normalized))
    .filter((option): option is TaskModelOption => option !== undefined);
}

export function getDefaultTaskModelId(
  settings: TaskModelSettings | null | undefined,
): string {
  return normalizeTaskModelSettings(settings).defaultModelId;
}

export function getDefaultTaskModel(
  settings: TaskModelSettings | null | undefined,
): TaskModelOption {
  const normalized = normalizeTaskModelSettings(settings);
  const defaultModelId = getDefaultTaskModelId(settings);

  return (
    getTaskModelOptionById(defaultModelId, normalized) ??
    TASK_MODEL_CATALOG_BY_ID.get(DEFAULT_TASK_MODEL_ID) ??
    normalized.models?.[0] ??
    TASK_MODEL_CATALOG[0]!
  );
}

export function isTaskModelIdAllowed(
  settings: TaskModelSettings | null | undefined,
  modelId: string,
): boolean {
  return normalizeTaskModelSettings(settings).allowedModelIds.includes(modelId);
}

export function resolveRequestedTaskModelIdFromText(options: {
  text: string;
  settings: TaskModelSettings | null | undefined;
}): string | undefined {
  const normalizedText = normalizeTaskModelMatchText(options.text);

  if (!normalizedText) {
    return undefined;
  }

  const enabledModels = getEnabledTaskModels(options.settings);
  const exactMatch = enabledModels.find((option) =>
    getNormalizedTaskModelSearchTerms(option).some((term) =>
      normalizedTextContainsPhrase(normalizedText, term),
    ),
  );

  if (exactMatch) {
    return exactMatch.id;
  }

  const familyMatches = enabledModels
    .map((option) => ({
      option,
      index: getTaskModelFamilyAliases(option.family)
        .flatMap((alias) => {
          const index = getNormalizedPhraseMatchIndex(
            normalizedText,
            normalizeTaskModelMatchText(alias),
          );

          return index === undefined ? [] : [index];
        })
        .sort((left, right) => left - right)[0],
    }))
    .filter(
      (match): match is { option: TaskModelOption; index: number } =>
        typeof match.index === 'number',
    )
    .filter(({ option }) =>
      hasTaskModelFamilyIntent(normalizedText, option.family),
    )
    .sort((left, right) => left.index - right.index);

  if (familyMatches.length === 0) {
    return undefined;
  }

  const selectedFamily = familyMatches[0]?.option.family;
  const highestVersionMatch = enabledModels
    .filter((option) => option.family === selectedFamily)
    .sort((left, right) =>
      right.displayName.localeCompare(left.displayName, undefined, {
        numeric: true,
        sensitivity: 'base',
      }),
    )[0];

  return highestVersionMatch?.id;
}
