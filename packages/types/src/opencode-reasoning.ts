import { REASONING_EFFORT_VALUES, type ReasoningEffort } from './task-runs';
import { normalizeTaskModelReasoningAlias } from './task-model-reasoning';

const ANTHROPIC_THINKING_BUDGET_TOKENS: Record<ReasoningEffort, number> = {
  low: 4_000,
  medium: 8_000,
  high: 16_000,
  xhigh: 31_999,
  max: 31_999,
};

type AnthropicThinkingMode = 'adaptive' | 'adaptive-no-xhigh' | 'budget';

function parseAnthropicModelVersion(
  modelID: string,
  family: 'opus' | 'sonnet' | 'haiku',
): { major: number; minor: number } | null {
  const pattern = new RegExp(
    `${family}-(\\d+)(?:[.-](\\d+))?(?:[.@-]|$)|claude-(\\d+)(?:[.-](\\d+))?-${family}(?:[.@-]|$)`,
    'iu',
  );
  const match = pattern.exec(modelID);

  if (!match) {
    return null;
  }

  return {
    major: Number(match[1] ?? match[3]),
    minor: Number(match[2] ?? match[4] ?? 0),
  };
}

function resolveAnthropicThinkingMode(modelID: string): AnthropicThinkingMode {
  const id = modelID.toLowerCase();

  if (id.includes('fable') || id.includes('mythos')) {
    return 'adaptive';
  }

  const opus = parseAnthropicModelVersion(id, 'opus');

  if (opus) {
    if (opus.major > 4 || (opus.major === 4 && opus.minor >= 7)) {
      return 'adaptive';
    }

    return opus.major === 4 && opus.minor === 6
      ? 'adaptive-no-xhigh'
      : 'budget';
  }

  const sonnet = parseAnthropicModelVersion(id, 'sonnet');

  if (sonnet) {
    if (sonnet.major >= 5) {
      return 'adaptive';
    }

    return sonnet.major === 4 && sonnet.minor === 6
      ? 'adaptive-no-xhigh'
      : 'budget';
  }

  const haiku = parseAnthropicModelVersion(id, 'haiku');

  if (haiku && (haiku.major > 5 || (haiku.major === 5 && haiku.minor >= 5))) {
    return 'adaptive';
  }

  return 'budget';
}

function buildAnthropicReasoningOptions(
  modelID: string,
  reasoningEffort: ReasoningEffort,
): Record<string, unknown> {
  const mode = resolveAnthropicThinkingMode(modelID);

  if (mode === 'budget') {
    return {
      thinking: {
        type: 'enabled',
        budgetTokens: ANTHROPIC_THINKING_BUDGET_TOKENS[reasoningEffort],
      },
    };
  }

  return {
    thinking: {
      type: 'adaptive',
      ...(mode === 'adaptive' ? { display: 'summarized' } : {}),
    },
    effort:
      mode === 'adaptive-no-xhigh' && reasoningEffort === 'xhigh'
        ? 'high'
        : reasoningEffort,
  };
}

function buildAmazonBedrockReasoningOptions(
  modelID: string,
  reasoningEffort: ReasoningEffort,
): Record<string, unknown> | null {
  const normalizedModelID = modelID.toLowerCase();

  if (normalizedModelID.includes('anthropic.')) {
    const mode = resolveAnthropicThinkingMode(modelID);

    if (mode === 'budget') {
      return {
        reasoningConfig: {
          type: 'enabled',
          budgetTokens: ANTHROPIC_THINKING_BUDGET_TOKENS[reasoningEffort],
        },
      };
    }

    return {
      reasoningConfig: {
        type: 'adaptive',
        maxReasoningEffort:
          mode === 'adaptive-no-xhigh' && reasoningEffort === 'xhigh'
            ? 'high'
            : reasoningEffort,
        ...(mode === 'adaptive' ? { display: 'summarized' } : {}),
      },
    };
  }

  if (normalizedModelID.includes('amazon.nova')) {
    return {
      reasoningConfig: {
        type: 'enabled',
        maxReasoningEffort:
          reasoningEffort === 'low' || reasoningEffort === 'medium'
            ? reasoningEffort
            : 'high',
      },
    };
  }

  return null;
}

const GITHUB_COPILOT_MODEL_EFFORT_SUPPORT: ReadonlyArray<{
  pattern: RegExp;
  supported: readonly ReasoningEffort[];
}> = [
  { pattern: /kimi-k2\.7/iu, supported: [] },
  { pattern: /kimi-k3/iu, supported: ['low', 'high', 'max'] },
  {
    pattern: /claude-(?:opus|sonnet)-4\.6/iu,
    supported: ['low', 'medium', 'high', 'max'],
  },
];

function clampReasoningEffortToSupported(
  effort: ReasoningEffort,
  supported: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
  if (supported.includes(effort)) {
    return effort;
  }

  const configuredIndex = REASONING_EFFORT_VALUES.indexOf(effort);

  for (let index = configuredIndex - 1; index >= 0; index--) {
    if (supported.includes(REASONING_EFFORT_VALUES[index]!)) {
      return REASONING_EFFORT_VALUES[index];
    }
  }

  for (
    let index = configuredIndex + 1;
    index < REASONING_EFFORT_VALUES.length;
    index++
  ) {
    if (supported.includes(REASONING_EFFORT_VALUES[index]!)) {
      return REASONING_EFFORT_VALUES[index];
    }
  }

  return undefined;
}

function buildGitHubCopilotReasoningOptions(
  modelID: string,
  reasoningEffort: ReasoningEffort,
): Record<string, unknown> | null {
  if (
    modelID.toLowerCase().includes('claude') &&
    resolveAnthropicThinkingMode(modelID) === 'budget'
  ) {
    return {
      thinking_budget: ANTHROPIC_THINKING_BUDGET_TOKENS[reasoningEffort],
    };
  }

  const constraint = GITHUB_COPILOT_MODEL_EFFORT_SUPPORT.find(({ pattern }) =>
    pattern.test(modelID),
  );

  if (!constraint) {
    return { reasoningEffort };
  }

  if (constraint.supported.length === 0) {
    return null;
  }

  const clamped = clampReasoningEffortToSupported(
    reasoningEffort,
    constraint.supported,
  );

  return clamped ? { reasoningEffort: clamped } : null;
}

export function splitTaskModelId(
  modelId: string,
): { providerID: string; modelID: string } | null {
  const trimmed = modelId.trim();
  const separatorIndex = trimmed.indexOf('/');

  if (separatorIndex <= 0 || separatorIndex === trimmed.length - 1) {
    return null;
  }

  return {
    providerID: trimmed.slice(0, separatorIndex),
    modelID: trimmed.slice(separatorIndex + 1),
  };
}

function isOpenAiStyleOpenRouterModel(modelID: string): boolean {
  const normalized = modelID.toLowerCase();

  return normalized.includes('openai/') || normalized.includes('gpt');
}

export function buildOpenCodeModelReasoningOptions(
  modelId: string,
  reasoningEffort: ReasoningEffort,
): Record<string, unknown> | null {
  const selection = splitTaskModelId(modelId);

  if (!selection) {
    return null;
  }

  reasoningEffort = normalizeTaskModelReasoningAlias(modelId, reasoningEffort);

  if (selection.providerID === 'amazon-bedrock') {
    return buildAmazonBedrockReasoningOptions(
      selection.modelID,
      reasoningEffort,
    );
  }

  switch (selection.providerID) {
    case 'openrouter': {
      const effort =
        reasoningEffort === 'xhigh' &&
        !isOpenAiStyleOpenRouterModel(selection.modelID)
          ? 'high'
          : reasoningEffort;

      return { reasoning: { effort } };
    }
    case 'anthropic':
    case 'bedrock-mantle':
      return buildAnthropicReasoningOptions(selection.modelID, reasoningEffort);
    case 'github-copilot':
      return buildGitHubCopilotReasoningOptions(
        selection.modelID,
        reasoningEffort,
      );
    case 'litellm':
      return {
        reasoningEffort: reasoningEffort === 'xhigh' ? 'high' : reasoningEffort,
      };
    default:
      return { reasoningEffort };
  }
}

export function mergeOpenCodeModelReasoningOptions(
  providerConfig: Record<string, unknown>,
  modelId: string,
  reasoningEffort: ReasoningEffort,
  mergeOptions?: { overrideExisting?: boolean },
): Record<string, unknown> {
  const selection = splitTaskModelId(modelId);
  const options = buildOpenCodeModelReasoningOptions(modelId, reasoningEffort);

  if (!selection || !options) {
    return providerConfig;
  }

  const providerEntry =
    providerConfig[selection.providerID] &&
    typeof providerConfig[selection.providerID] === 'object' &&
    !Array.isArray(providerConfig[selection.providerID])
      ? (providerConfig[selection.providerID] as Record<string, unknown>)
      : {};
  const models =
    providerEntry.models &&
    typeof providerEntry.models === 'object' &&
    !Array.isArray(providerEntry.models)
      ? (providerEntry.models as Record<string, unknown>)
      : {};

  const existingModel = models[selection.modelID];
  if (existingModel && !mergeOptions?.overrideExisting) {
    return providerConfig;
  }
  const existingModelConfig =
    existingModel &&
    typeof existingModel === 'object' &&
    !Array.isArray(existingModel)
      ? (existingModel as Record<string, unknown>)
      : {};
  const existingOptions =
    existingModelConfig.options &&
    typeof existingModelConfig.options === 'object' &&
    !Array.isArray(existingModelConfig.options)
      ? (existingModelConfig.options as Record<string, unknown>)
      : {};

  return {
    ...providerConfig,
    [selection.providerID]: {
      ...providerEntry,
      models: {
        ...models,
        [selection.modelID]: {
          ...existingModelConfig,
          options: { ...existingOptions, ...options },
        },
      },
    },
  };
}

const OPENCODE_MODEL_REASONING_OPTION_KEYS = [
  'thinking',
  'effort',
  'reasoning',
  'reasoningEffort',
  'reasoningConfig',
  'thinking_budget',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stripOpenCodeModelReasoningOptions(
  providerConfig: Record<string, unknown>,
): Record<string, unknown> {
  const strippedProviders: Record<string, unknown> = {};

  for (const [providerID, providerEntry] of Object.entries(providerConfig)) {
    if (!isPlainRecord(providerEntry) || !isPlainRecord(providerEntry.models)) {
      strippedProviders[providerID] = providerEntry;
      continue;
    }

    const strippedModels: Record<string, unknown> = {};

    for (const [modelID, modelEntry] of Object.entries(providerEntry.models)) {
      if (!isPlainRecord(modelEntry) || !isPlainRecord(modelEntry.options)) {
        strippedModels[modelID] = modelEntry;
        continue;
      }

      const options = { ...modelEntry.options };

      for (const key of OPENCODE_MODEL_REASONING_OPTION_KEYS) {
        delete options[key];
      }

      const stripped: Record<string, unknown> = { ...modelEntry };

      if (Object.keys(options).length > 0) {
        stripped.options = options;
      } else {
        delete stripped.options;
      }

      if (Object.keys(stripped).length > 0) {
        strippedModels[modelID] = stripped;
      }
    }

    const strippedEntry: Record<string, unknown> = { ...providerEntry };

    if (Object.keys(strippedModels).length > 0) {
      strippedEntry.models = strippedModels;
    } else {
      delete strippedEntry.models;
    }

    if (Object.keys(strippedEntry).length > 0) {
      strippedProviders[providerID] = strippedEntry;
    }
  }

  return strippedProviders;
}
