import {
  isReasoningEffort,
  REASONING_EFFORT_VALUES,
  TASK_MODEL_OVERRIDE_ROLES,
  type ReasoningEffort,
  type TaskModelOverrideRole,
  type TaskModelRoleOverrides,
} from './task-runs';
import {
  OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS,
  mapRecommendedTaskModels,
  type RecommendedTaskModelSlugMap,
  type SuggestedTaskModel,
} from './recommended-task-models';
import {
  applyImplicitLiteLlmModelPrefix,
  DEFAULT_TASK_MODEL_ID,
  ENABLED_DIRECT_TASK_MODEL_PROVIDER_IDS,
  getTaskModelProviderId,
  isTaskModelIdDisabled,
  resolveTaskModelIdAlias,
} from './task-models';
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  OPENAI_COMPATIBLE_PROTOCOL_OPTIONS,
  buildOpenAiCompatibleProviderInstance,
  getOpenAiCompatibleProviderInstance,
  isOpenAiCompatibleProviderId,
  listOpenAiCompatibleProviderInstancesFromEnvNames,
  type OpenAiCompatibleProviderInstance,
} from './openai-compatible-providers';

export const CHATGPT_SUBSCRIPTION_PROVIDER_ID = 'chatgpt' as const;

export const XAI_SUBSCRIPTION_PROVIDER_ID = 'xai-subscription' as const;

export const ROOMOTE_INFERENCE_PROVIDER_ID = 'roomote' as const;
export const ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME =
  'R_TRIAL_OPENROUTER_API_KEY' as const;
export const ROOMOTE_TRIAL_MODEL_PRESET_ID = 'trial' as const;

export const SETTINGS_ONLY_MODEL_PROVIDER_ENV_VAR_NAMES = [
  ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME,
] as const;

export function isSettingsOnlyProviderEnvVar(name: string): boolean {
  return SETTINGS_ONLY_MODEL_PROVIDER_ENV_VAR_NAMES.includes(
    name as (typeof SETTINGS_ONLY_MODEL_PROVIDER_ENV_VAR_NAMES)[number],
  );
}

export function getSetupProviderTaskModelPrefix(
  providerId: SetupModelProviderId,
): string {
  if (providerId === CHATGPT_SUBSCRIPTION_PROVIDER_ID) {
    return 'openai';
  }

  if (providerId === XAI_SUBSCRIPTION_PROVIDER_ID) {
    return 'xai';
  }

  return providerId;
}

export const OPENCODE_GO_API_KEY_ENV_VAR_NAME = 'OPENCODE_GO_API_KEY' as const;

export const SETUP_MODEL_PROVIDER_IDS = [
  ROOMOTE_INFERENCE_PROVIDER_ID,
  'openrouter',
  ...ENABLED_DIRECT_TASK_MODEL_PROVIDER_IDS,
  CHATGPT_SUBSCRIPTION_PROVIDER_ID,
  XAI_SUBSCRIPTION_PROVIDER_ID,
] as const;

export type BuiltinSetupModelProviderId =
  (typeof SETUP_MODEL_PROVIDER_IDS)[number];

export type SetupModelProviderId =
  | BuiltinSetupModelProviderId
  | `openai-compatible-${string}`;

export type SetupModelProviderAuthKind = 'api-key' | 'endpoint' | 'oauth';

type TaskModelRoleDescriptor = {
  modelConfigKey: string;
  reasoningConfigKey: string;
  modelEnvVar: string;
  reasoningEnvVar: string;
  defaultReasoningEffort: ReasoningEffort;
  modelFallback: 'deployment-default' | 'coding';
  reasoningModelFallback: 'configured' | 'coding';
  runtimeStatusKey: string;
  settingsModelInputKey: string;
  settingsReasoningInputKey: string;
  settingsModelInputOptional: boolean;
  invalidModelMessage: string;
  includeInSandbox: boolean;
  fallbackModelEnvVar: string;
  fallbackReasoningEnvVar: string;
  fallbackChainEnvVar: string;
  fallbackRuntime: readonly ModelFallbackRuntime[];
};

export type ModelFallbackRuntime =
  | 'harness'
  | 'subagent'
  | 'fast'
  | 'control-plane'
  | 'opencode-internal';

export const TASK_MODEL_ROLE_DESCRIPTORS = {
  coding: {
    modelConfigKey: 'roomoteModel',
    reasoningConfigKey: 'roomoteModelReasoningEffort',
    modelEnvVar: 'R_MODEL',
    reasoningEnvVar: 'R_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'medium',
    modelFallback: 'deployment-default',
    reasoningModelFallback: 'configured',
    runtimeStatusKey: 'codingModel',
    settingsModelInputKey: 'defaultModelId',
    settingsReasoningInputKey: 'codingModelReasoningEffort',
    settingsModelInputOptional: false,
    invalidModelMessage: 'Choose a valid default model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['harness'],
  },
  orchestration: {
    modelConfigKey: 'roomoteOrchestrationModel',
    reasoningConfigKey: 'roomoteOrchestrationModelReasoningEffort',
    modelEnvVar: 'R_ORCHESTRATION_MODEL',
    reasoningEnvVar: 'R_ORCHESTRATION_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'low',
    modelFallback: 'coding',
    reasoningModelFallback: 'configured',
    runtimeStatusKey: 'orchestrationModel',
    settingsModelInputKey: 'orchestrationModelId',
    settingsReasoningInputKey: 'orchestrationModelReasoningEffort',
    settingsModelInputOptional: true,
    invalidModelMessage: 'Choose a valid orchestration model.',
    includeInSandbox: false,
    fallbackModelEnvVar: 'R_ORCHESTRATION_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_ORCHESTRATION_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_ORCHESTRATION_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['fast', 'control-plane'],
  },
  helper: {
    modelConfigKey: 'roomoteSmallModel',
    reasoningConfigKey: 'roomoteSmallModelReasoningEffort',
    modelEnvVar: 'R_SMALL_MODEL',
    reasoningEnvVar: 'R_SMALL_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'low',
    modelFallback: 'coding',
    reasoningModelFallback: 'coding',
    runtimeStatusKey: 'helperModel',
    settingsModelInputKey: 'helperModelId',
    settingsReasoningInputKey: 'helperModelReasoningEffort',
    settingsModelInputOptional: false,
    invalidModelMessage: 'Choose a valid helper model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_SMALL_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_SMALL_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_SMALL_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['control-plane', 'opencode-internal'],
  },
  vision: {
    modelConfigKey: 'roomoteVisionModel',
    reasoningConfigKey: 'roomoteVisionModelReasoningEffort',
    modelEnvVar: 'R_VISION_MODEL',
    reasoningEnvVar: 'R_VISION_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'low',
    modelFallback: 'coding',
    reasoningModelFallback: 'configured',
    runtimeStatusKey: 'visionModel',
    settingsModelInputKey: 'visionModelId',
    settingsReasoningInputKey: 'visionModelReasoningEffort',
    settingsModelInputOptional: false,
    invalidModelMessage: 'Choose a valid vision model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_VISION_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_VISION_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_VISION_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['subagent'],
  },
  audioVideo: {
    modelConfigKey: 'roomoteAudioVideoModel',
    reasoningConfigKey: 'roomoteAudioVideoModelReasoningEffort',
    modelEnvVar: 'R_AUDIO_VIDEO_MODEL',
    reasoningEnvVar: 'R_AUDIO_VIDEO_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'low',
    modelFallback: 'coding',
    reasoningModelFallback: 'configured',
    runtimeStatusKey: 'audioVideoModel',
    settingsModelInputKey: 'audioVideoModelId',
    settingsReasoningInputKey: 'audioVideoModelReasoningEffort',
    settingsModelInputOptional: true,
    invalidModelMessage: 'Choose a valid audio and video model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_AUDIO_VIDEO_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_AUDIO_VIDEO_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_AUDIO_VIDEO_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['control-plane'],
  },
  codeReview: {
    modelConfigKey: 'roomoteCodeReviewModel',
    reasoningConfigKey: 'roomoteCodeReviewModelReasoningEffort',
    modelEnvVar: 'R_CODE_REVIEW_MODEL',
    reasoningEnvVar: 'R_CODE_REVIEW_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'high',
    modelFallback: 'coding',
    reasoningModelFallback: 'coding',
    runtimeStatusKey: 'codeReviewModel',
    settingsModelInputKey: 'codeReviewModelId',
    settingsReasoningInputKey: 'codeReviewModelReasoningEffort',
    settingsModelInputOptional: false,
    invalidModelMessage: 'Choose a valid code review model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_CODE_REVIEW_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_CODE_REVIEW_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_CODE_REVIEW_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['harness'],
  },
  explore: {
    modelConfigKey: 'roomoteExploreModel',
    reasoningConfigKey: 'roomoteExploreModelReasoningEffort',
    modelEnvVar: 'R_EXPLORE_MODEL',
    reasoningEnvVar: 'R_EXPLORE_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'low',
    modelFallback: 'coding',
    reasoningModelFallback: 'coding',
    runtimeStatusKey: 'exploreModel',
    settingsModelInputKey: 'exploreModelId',
    settingsReasoningInputKey: 'exploreModelReasoningEffort',
    settingsModelInputOptional: true,
    invalidModelMessage: 'Choose a valid explore model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_EXPLORE_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_EXPLORE_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_EXPLORE_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['subagent'],
  },
  planning: {
    modelConfigKey: 'roomotePlanningModel',
    reasoningConfigKey: 'roomotePlanningModelReasoningEffort',
    modelEnvVar: 'R_PLANNING_MODEL',
    reasoningEnvVar: 'R_PLANNING_MODEL_REASONING_EFFORT',
    defaultReasoningEffort: 'high',
    modelFallback: 'coding',
    reasoningModelFallback: 'coding',
    runtimeStatusKey: 'planningModel',
    settingsModelInputKey: 'planningModelId',
    settingsReasoningInputKey: 'planningModelReasoningEffort',
    settingsModelInputOptional: false,
    invalidModelMessage: 'Choose a valid advisor model.',
    includeInSandbox: true,
    fallbackModelEnvVar: 'R_PLANNING_MODEL_FALLBACK',
    fallbackReasoningEnvVar: 'R_PLANNING_MODEL_FALLBACK_REASONING_EFFORT',
    fallbackChainEnvVar: 'R_PLANNING_MODEL_FALLBACK_CHAIN',
    fallbackRuntime: ['subagent'],
  },
} as const satisfies Record<string, TaskModelRoleDescriptor>;

export type TaskModelRole = keyof typeof TASK_MODEL_ROLE_DESCRIPTORS;

export const TASK_MODEL_ROLE_DISPLAY_NAMES = {
  coding: 'coding',
  orchestration: 'orchestration',
  helper: 'helper',
  vision: 'vision',
  audioVideo: 'audio and video',
  codeReview: 'code review',
  explore: 'explore',
  planning: 'advisor',
} as const satisfies Record<TaskModelRole, string>;

export type UserTaskModelMappingRole = {
  modelId: string;
  reasoningEffort: ReasoningEffort | null;
};

export type UserTaskModelMapping = Record<
  TaskModelRole,
  UserTaskModelMappingRole
>;

export const TASK_MODEL_ROLES = Object.freeze(
  Object.keys(TASK_MODEL_ROLE_DESCRIPTORS) as TaskModelRole[],
);

type SandboxTaskModelRole = {
  [Role in TaskModelRole]: (typeof TASK_MODEL_ROLE_DESCRIPTORS)[Role]['includeInSandbox'] extends true
    ? Role
    : never;
}[TaskModelRole];

export const SANDBOX_TASK_MODEL_ROLES = Object.freeze(
  TASK_MODEL_ROLES.filter(
    (role): role is SandboxTaskModelRole =>
      TASK_MODEL_ROLE_DESCRIPTORS[role].includeInSandbox,
  ),
);

export type RecommendedRoleModels = Partial<
  Record<Exclude<TaskModelRole, 'coding'>, string>
>;

export type RecommendedRoleReasoningEfforts = Partial<
  Record<Exclude<TaskModelRole, 'coding'>, ReasoningEffort>
>;

export type RecommendedPresetRole = {
  modelId: string;
  displayName?: string;
  family?: string;
  reasoningEffort?: ReasoningEffort;
};

export type RecommendedModelPreset = {
  id: string;
  label: string;
  default?: boolean;
  roles: Partial<Record<TaskModelRole, RecommendedPresetRole>>;
};

export type SetupModelProviderEnvField = {
  envVarName: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  options?: readonly { value: string; label: string }[];
};

export const ZAI_REGION_OPTIONS = [
  { value: 'global', label: 'International' },
  { value: 'china', label: 'China' },
] as const;

export type SetupModelProviderDescriptor = {
  id: SetupModelProviderId;
  label: string;
  envVarName?: string;
  envVarLabel?: string;
  credentialHelp?: {
    text: string;
    href: string;
    linkLabel: string;
  };
  additionalEnvFields?: readonly SetupModelProviderEnvField[];
  defaultRoomoteModel: string;
  authKind: SetupModelProviderAuthKind;
  suggestedTaskModels: readonly SuggestedTaskModel[];
  dynamicModels?: boolean;
  hidden?: boolean;
  allowMultipleConnections?: boolean;
  recommendedPresets?: readonly RecommendedModelPreset[];
  recommendedRoleModels?: RecommendedRoleModels;
  recommendedRoleReasoningEfforts?: RecommendedRoleReasoningEfforts;
};

function buildRecommendedCodingPresetRoles(
  modelId: string,
  reasoningEffort?: ReasoningEffort,
): RecommendedModelPreset['roles'] {
  return {
    coding: {
      modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    },
  };
}

const DEFAULT_RECOMMENDED_PRESET_ID = 'default';
const LUNA_DEFAULT_RECOMMENDED_PRESET_ID = 'luna-default';

function buildRecommendedAllRoleModels(
  modelId: string,
  reasoningEffort?: ReasoningEffort,
): RecommendedModelPreset['roles'] {
  return Object.fromEntries(
    TASK_MODEL_ROLES.filter((role) => role !== 'orchestration').map((role) => [
      role,
      {
        modelId,
        ...(role === 'coding' && reasoningEffort ? { reasoningEffort } : {}),
      },
    ]),
  ) as RecommendedModelPreset['roles'];
}

function buildLunaDefaultModelPreset(modelId: string): RecommendedModelPreset {
  return {
    id: LUNA_DEFAULT_RECOMMENDED_PRESET_ID,
    label: 'Default',
    default: true,
    roles: buildRecommendedAllRoleModels(modelId, 'medium'),
  };
}

function buildLegacyRecommendedModelPreset(options: {
  defaultModelId: string;
  recommendedCodingModelId?: string;
  recommendedRoleModels: RecommendedRoleModels;
  recommendedRoleReasoningEfforts?: RecommendedRoleReasoningEfforts;
  defaultPreset?: boolean;
}): RecommendedModelPreset {
  const roles: RecommendedModelPreset['roles'] = {
    coding: {
      modelId: options.recommendedCodingModelId ?? options.defaultModelId,
    },
    ...Object.fromEntries(
      Object.entries(options.recommendedRoleModels).map(([role, modelId]) => {
        const reasoningEffort =
          options.recommendedRoleReasoningEfforts?.[
            role as keyof RecommendedRoleReasoningEfforts
          ];

        return [
          role,
          {
            modelId,
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
        ];
      }),
    ),
  };

  return {
    id: DEFAULT_RECOMMENDED_PRESET_ID,
    label: 'Recommended',
    ...(options.defaultPreset ? { default: true } : {}),
    roles,
  };
}

function buildDefaultAndRecommendedModelPresets(options: {
  defaultModelId: string;
  recommendedCodingModelId?: string;
  recommendedRoleModels: RecommendedRoleModels;
  recommendedRoleReasoningEfforts?: RecommendedRoleReasoningEfforts;
}): readonly RecommendedModelPreset[] {
  return [
    buildLunaDefaultModelPreset(options.defaultModelId),
    buildLegacyRecommendedModelPreset(options),
  ];
}

export const DEFAULT_SETUP_MODEL_PROVIDER_ID: SetupModelProviderId =
  'openrouter';

export const DEV_LOGIN_INFERENCE_API_KEY_PLACEHOLDER =
  'roomote-dev-login-intentionally-invalid';

const OPENAI_RECOMMENDED_MODEL_PRESETS = [
  buildLunaDefaultModelPreset('openai/gpt-5.6-luna'),
  {
    id: 'default',
    label: 'Recommended',
    roles: {
      coding: {
        modelId: 'openai/gpt-6.1-sol',
        reasoningEffort: 'medium',
      },
      helper: {
        modelId: 'openai/gpt-6-luna',
        reasoningEffort: 'low',
      },
      vision: {
        modelId: 'openai/gpt-6.1-sol',
        reasoningEffort: 'low',
      },
      codeReview: {
        modelId: 'openai/gpt-5.6-terra',
        reasoningEffort: 'high',
      },
      explore: {
        modelId: 'openai/gpt-6-luna',
        reasoningEffort: 'low',
      },
      planning: {
        modelId: 'openai/gpt-6.1-sol',
        reasoningEffort: 'xhigh',
      },
    },
  },
  {
    id: 'luna-max',
    label: 'Luna Max',
    roles: {
      coding: {
        modelId: 'openai/gpt-6-luna',
        reasoningEffort: 'max',
      },
      helper: {
        modelId: 'openai/gpt-6-luna',
        reasoningEffort: 'low',
      },
      vision: {
        modelId: 'openai/gpt-6.1-sol',
        reasoningEffort: 'low',
      },
      codeReview: {
        modelId: 'openai/gpt-5.6-terra',
        reasoningEffort: 'high',
      },
      explore: {
        modelId: 'openai/gpt-6-luna',
        reasoningEffort: 'low',
      },
      planning: {
        modelId: 'openai/gpt-6.1-sol',
        reasoningEffort: 'xhigh',
      },
    },
  },
] as const satisfies readonly RecommendedModelPreset[];

const OPENROUTER_EFFICIENT_MODEL_PRESET = {
  id: 'efficient',
  label: 'Efficient',
  roles: buildRecommendedAllRoleModels('openrouter/openai/gpt-6-luna'),
} as const satisfies RecommendedModelPreset;

function rebaseOpenRouterModelIdForRoomote(modelId: string): string {
  return modelId.replace(/^openrouter\//u, `${ROOMOTE_INFERENCE_PROVIDER_ID}/`);
}

export function rebaseRoomoteModelIdToUpstream(modelId: string): string | null {
  const prefix = `${ROOMOTE_INFERENCE_PROVIDER_ID}/`;

  return modelId.startsWith(prefix) ? modelId.slice(prefix.length) : null;
}

function rebaseOpenRouterPresetForRoomote(
  preset: RecommendedModelPreset,
): RecommendedModelPreset {
  return {
    ...preset,
    roles: Object.fromEntries(
      Object.entries(preset.roles).map(([role, config]) => [
        role,
        {
          ...config,
          modelId: rebaseOpenRouterModelIdForRoomote(config.modelId),
        },
      ]),
    ) as RecommendedModelPreset['roles'],
  };
}

const ROOMOTE_TRIAL_MODEL_PRESET = {
  ...rebaseOpenRouterPresetForRoomote(
    buildLunaDefaultModelPreset('openrouter/openai/gpt-5.6-luna'),
  ),
  id: ROOMOTE_TRIAL_MODEL_PRESET_ID,
  label: 'Roomote Trial',
  default: true,
} as const satisfies RecommendedModelPreset;

export const SETUP_MODEL_PROVIDER_CATALOG = [
  {
    id: ROOMOTE_INFERENCE_PROVIDER_ID,
    label: 'Roomote inference',
    envVarName: ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME,
    defaultRoomoteModel: ROOMOTE_TRIAL_MODEL_PRESET.roles.coding!.modelId,
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels(
      Object.fromEntries(
        Object.entries(OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS).map(
          ([modelId, openRouterModelId]) => [
            modelId,
            rebaseOpenRouterModelIdForRoomote(openRouterModelId),
          ],
        ),
      ) as RecommendedTaskModelSlugMap,
    ),
    recommendedPresets: [ROOMOTE_TRIAL_MODEL_PRESET],
    hidden: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    envVarName: 'OPENROUTER_API_KEY',
    defaultRoomoteModel: DEFAULT_TASK_MODEL_ID,
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels(
      OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS,
    ),
    recommendedPresets: [
      buildLunaDefaultModelPreset(DEFAULT_TASK_MODEL_ID),
      {
        id: 'balanced',
        label: 'Balanced',
        roles: {
          coding: {
            modelId: 'openrouter/openai/gpt-5.6-terra',
            reasoningEffort: 'medium',
          },
          helper: {
            modelId: 'openrouter/google/gemini-3.8-flash',
            reasoningEffort: 'low',
          },
          codeReview: {
            modelId: 'openrouter/anthropic/claude-sonnet-5.5',
            reasoningEffort: 'medium',
          },
          explore: {
            modelId: 'openrouter/google/gemini-3.8-flash',
            reasoningEffort: 'low',
          },
          planning: {
            modelId: 'openrouter/anthropic/claude-opus-5.5',
            reasoningEffort: 'high',
          },
        },
      },
      {
        id: 'quick-turnaround',
        label: 'Quick turnaround',
        roles: {
          coding: {
            modelId: 'openrouter/google/gemini-3.8-flash',
            reasoningEffort: 'low',
          },
          helper: {
            modelId: 'openrouter/google/gemini-3.8-flash',
            reasoningEffort: 'low',
          },
          codeReview: {
            modelId: 'openrouter/anthropic/claude-sonnet-5.5',
            reasoningEffort: 'medium',
          },
          explore: {
            modelId: 'openrouter/google/gemini-3.8-flash',
            reasoningEffort: 'low',
          },
          planning: {
            modelId: 'openrouter/anthropic/claude-opus-5.5',
            reasoningEffort: 'medium',
          },
        },
      },
      OPENROUTER_EFFICIENT_MODEL_PRESET,
    ],
  },
  {
    id: 'vercel',
    label: 'Vercel AI Gateway',
    envVarName: 'AI_GATEWAY_API_KEY',
    defaultRoomoteModel: 'vercel/openai/gpt-5.6-luna',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-2': 'vercel/anthropic/claude-fable-5.2',
      'claude-haiku-5-5': 'vercel/anthropic/claude-haiku-5.5',
      'claude-opus-5-5': 'vercel/anthropic/claude-opus-5.5',
      'claude-sonnet-5-5': 'vercel/anthropic/claude-sonnet-5.5',
      'gpt-6-astra': 'vercel/openai/gpt-6-astra',
      'gpt-6-2-astra': 'vercel/openai/gpt-6.2-astra',
      'gpt-5-6-sol': 'vercel/openai/gpt-5.6-sol',
      'gpt-6-sol': 'vercel/openai/gpt-6-sol',
      'gpt-6-1-sol': 'vercel/openai/gpt-6.1-sol',
      'gpt-6-2-sol': 'vercel/openai/gpt-6.2-sol',
      'gpt-6-1-terra': 'vercel/openai/gpt-6.1-terra',
      'gpt-5-6-terra': 'vercel/openai/gpt-5.6-terra',
      'gpt-5-6-luna': 'vercel/openai/gpt-5.6-luna',
      'gpt-6-luna': 'vercel/openai/gpt-6-luna',
      'gemini-3-8-flash': 'vercel/google/gemini-3.8-flash',
      'deepseek-v4-1-flash': 'vercel/deepseek/deepseek-v4.1-flash',
      'deepseek-v4-pro-0813': 'vercel/deepseek/deepseek-v4-pro-0813',
      'glm-5-3-flash': 'vercel/zai/glm-5.3-flash',
      'glm-5-3': 'vercel/zai/glm-5.3',
      'kimi-k3-1-pro': 'vercel/moonshotai/kimi-k3.1-pro',
      'kimi-k3-1-pro-highspeed': 'vercel/moonshotai/kimi-k3.1-pro-highspeed',
      'kimi-k3': 'vercel/moonshotai/kimi-k3',
      'kimi-k2-7-code': 'vercel/moonshotai/kimi-k2.7-code',
      'qwen3-8-max': 'vercel/alibaba/qwen3.8-max',
      'minimax-m3': 'vercel/minimax/minimax-m3',
      'grok-4-7': 'vercel/spacexai/grok-4.7',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'vercel/openai/gpt-5.6-luna',
      recommendedCodingModelId: 'vercel/openai/gpt-5.6-terra',
      recommendedRoleModels: {
        helper: 'vercel/google/gemini-3.8-flash',
        codeReview: 'vercel/anthropic/claude-sonnet-5.5',
        explore: 'vercel/google/gemini-3.8-flash',
        planning: 'vercel/anthropic/claude-opus-5.5',
      },
      recommendedRoleReasoningEfforts: { codeReview: 'medium' },
    }),
  },
  {
    id: 'requesty',
    label: 'Requesty',
    envVarName: 'REQUESTY_API_KEY',
    defaultRoomoteModel: 'requesty/gpt-5.6-luna@eu',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-2': 'requesty/anthropic/claude-fable-5.2',
      'claude-haiku-5-5': 'requesty/anthropic/claude-haiku-5-5',
      'claude-opus-5-5': 'requesty/anthropic/claude-opus-5-5',
      'claude-sonnet-5-5': 'requesty/anthropic/claude-sonnet-5-5',
      'gpt-5-6-sol': 'requesty/gpt-5.6-sol@eu',
      'gpt-6-sol': 'requesty/gpt-6-sol@eu',
      'gpt-6-1-sol': 'requesty/gpt-6.1-sol@eu',
      'gpt-6-2-sol': 'requesty/gpt-6.2-sol@eu',
      'gpt-6-1-terra': 'requesty/azure/gpt-6.1-terra@swedencentral',
      'gpt-5-6-terra': 'requesty/gpt-5.6-terra@eu',
      'gpt-5-6-luna': 'requesty/gpt-5.6-luna@eu',
      'gpt-6-luna': 'requesty/gpt-6-luna@eu',
      'gemini-3-8-flash': 'requesty/gemini-3.8-flash',
      'glm-5-3-flash': 'requesty/glm-5.3-flash',
      'glm-5-3': 'requesty/glm-5.3',
      'kimi-k3': 'requesty/kimi-k3',
      'grok-4-7': 'requesty/xai/grok-4.7',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'requesty/gpt-5.6-luna@eu',
      recommendedCodingModelId: 'requesty/anthropic/claude-sonnet-5-5',
      recommendedRoleModels: {
        helper: 'requesty/gemini-3.8-flash',
        codeReview: 'requesty/anthropic/claude-sonnet-5-5',
        explore: 'requesty/gemini-3.8-flash',
        planning: 'requesty/anthropic/claude-opus-5-5',
      },
      recommendedRoleReasoningEfforts: { codeReview: 'medium' },
    }),
  },
  {
    id: 'baseten',
    label: 'Baseten',
    envVarName: 'BASETEN_API_KEY',
    defaultRoomoteModel: 'baseten/moonshotai/Kimi-K2.7-Code',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'deepseek-v4-pro-0813': 'baseten/deepseek-ai/DeepSeek-V4-Pro',
      'glm-5-2': 'baseten/zai-org/GLM-5.2',
      'kimi-k3': 'baseten/moonshotai/Kimi-K3',
      'kimi-k2-7-code': 'baseten/moonshotai/Kimi-K2.7-Code',
    }),
  },
  {
    id: 'togetherai',
    label: 'Together AI',
    envVarName: 'TOGETHER_API_KEY',
    defaultRoomoteModel: 'togetherai/deepseek-ai/DeepSeek-V4-Pro',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'deepseek-v4-pro-0813': 'togetherai/deepseek-ai/DeepSeek-V4-Pro',
      'glm-5-2': 'togetherai/zai-org/GLM-5.2',
      'kimi-k3': 'togetherai/moonshotai/Kimi-K3',
      'kimi-k2-7-code': 'togetherai/moonshotai/Kimi-K2.7-Code',
      'minimax-m3': 'togetherai/MiniMaxAI/MiniMax-M3',
    }),
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    envVarName: 'DEEPSEEK_API_KEY',
    defaultRoomoteModel: 'deepseek/deepseek-v4-pro',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Paste an API key from the DeepSeek platform.',
      href: 'https://platform.deepseek.com/api_keys',
      linkLabel: 'Open DeepSeek API keys',
    },
    suggestedTaskModels: mapRecommendedTaskModels({
      'deepseek-v4-1-flash': 'deepseek/deepseek-flash',
      'deepseek-v4-pro-0813': 'deepseek/deepseek-v4-pro',
    }),
    recommendedRoleModels: {
      helper: 'deepseek/deepseek-flash',
      vision: 'deepseek/deepseek-flash',
      explore: 'deepseek/deepseek-flash',
    },
  },
  {
    id: 'openai',
    label: 'OpenAI',
    envVarName: 'OPENAI_API_KEY',
    defaultRoomoteModel: 'openai/gpt-5.6-luna',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'gpt-6-astra': 'openai/gpt-6-astra',
      'gpt-6-2-astra': 'openai/gpt-6.2-astra',
      'gpt-5-6-sol': 'openai/gpt-5.6-sol',
      'gpt-6-sol': 'openai/gpt-6-sol',
      'gpt-6-1-sol': 'openai/gpt-6.1-sol',
      'gpt-6-2-sol': 'openai/gpt-6.2-sol',
      'gpt-6-1-terra': 'openai/gpt-6.1-terra',
      'gpt-5-6-terra': 'openai/gpt-5.6-terra',
      'gpt-5-6-luna': 'openai/gpt-5.6-luna',
      'gpt-6-luna': 'openai/gpt-6-luna',
    }),
    recommendedPresets: OPENAI_RECOMMENDED_MODEL_PRESETS,
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    envVarName: 'AZURE_API_KEY',
    defaultRoomoteModel: 'azure/gpt-5.6-luna',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Create an Azure OpenAI resource and deploy each model with a deployment name that exactly matches its model ID, such as gpt-5.6-terra.',
      href: 'https://portal.azure.com/',
      linkLabel: 'Open Azure portal',
    },
    additionalEnvFields: [
      {
        envVarName: 'AZURE_RESOURCE_NAME',
        label: 'Resource name',
        secret: false,
        required: true,
        placeholder: 'my-resource',
      },
    ],
    suggestedTaskModels: mapRecommendedTaskModels({
      'gpt-5-6-sol': 'azure/gpt-5.6-sol',
      'gpt-6-sol': 'azure/gpt-6-sol',
      'gpt-6-1-sol': 'azure/gpt-6.1-sol',
      'gpt-6-2-sol': 'azure/gpt-6.2-sol',
      'gpt-6-1-terra': 'azure/gpt-6.1-terra',
      'gpt-5-6-terra': 'azure/gpt-5.6-terra',
      'gpt-5-6-luna': 'azure/gpt-5.6-luna',
      'gpt-6-luna': 'azure/gpt-6-luna',
      'claude-opus-5-5': 'azure/claude-opus-5-5',
      'claude-haiku-5-5': 'azure/claude-haiku-5-5',
      'claude-sonnet-5-5': 'azure/claude-sonnet-5-5',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'azure/gpt-5.6-luna',
      recommendedCodingModelId: 'azure/gpt-5.6-terra',
      recommendedRoleModels: {
        helper: 'azure/gpt-6-luna',
        codeReview: 'azure/gpt-6.1-sol',
        explore: 'azure/gpt-6-luna',
        planning: 'azure/gpt-6.1-sol',
      },
    }),
  },
  {
    id: 'azure-cognitive-services',
    label: 'Azure AI Foundry',
    envVarName: 'AZURE_COGNITIVE_SERVICES_API_KEY',
    defaultRoomoteModel: 'azure-cognitive-services/gpt-5.6-luna',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Create an Azure AI Foundry resource and deploy each model with a deployment name that exactly matches its model ID, such as gpt-5.6-terra.',
      href: 'https://portal.azure.com/',
      linkLabel: 'Open Azure portal',
    },
    additionalEnvFields: [
      {
        envVarName: 'AZURE_COGNITIVE_SERVICES_RESOURCE_NAME',
        label: 'Resource name',
        secret: false,
        required: true,
        placeholder: 'my-resource',
      },
    ],
    suggestedTaskModels: mapRecommendedTaskModels({
      'gpt-5-6-sol': 'azure-cognitive-services/gpt-5.6-sol',
      'gpt-6-sol': 'azure-cognitive-services/gpt-6-sol',
      'gpt-6-1-sol': 'azure-cognitive-services/gpt-6.1-sol',
      'gpt-6-2-sol': 'azure-cognitive-services/gpt-6.2-sol',
      'gpt-6-1-terra': 'azure-cognitive-services/gpt-6.1-terra',
      'gpt-5-6-terra': 'azure-cognitive-services/gpt-5.6-terra',
      'gpt-5-6-luna': 'azure-cognitive-services/gpt-5.6-luna',
      'gpt-6-luna': 'azure-cognitive-services/gpt-6-luna',
      'claude-opus-5-5': 'azure-cognitive-services/claude-opus-5-5',
      'claude-haiku-5-5': 'azure-cognitive-services/claude-haiku-5-5',
      'claude-sonnet-5-5': 'azure-cognitive-services/claude-sonnet-5-5',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'azure-cognitive-services/gpt-5.6-luna',
      recommendedCodingModelId: 'azure-cognitive-services/gpt-5.6-terra',
      recommendedRoleModels: {
        helper: 'azure-cognitive-services/gpt-6-luna',
        codeReview: 'azure-cognitive-services/gpt-6.1-sol',
        explore: 'azure-cognitive-services/gpt-6-luna',
        planning: 'azure-cognitive-services/gpt-6.1-sol',
      },
    }),
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    envVarName: 'ANTHROPIC_API_KEY',
    defaultRoomoteModel: 'anthropic/claude-sonnet-5-5',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-2': 'anthropic/claude-fable-5-2',
      'claude-haiku-5-5': 'anthropic/claude-haiku-5-5',
      'claude-opus-5-5': 'anthropic/claude-opus-5-5',
      'claude-sonnet-5-5': 'anthropic/claude-sonnet-5-5',
    }),
    recommendedRoleModels: {
      helper: 'anthropic/claude-haiku-5-5',
      codeReview: 'anthropic/claude-sonnet-5-5',
      explore: 'anthropic/claude-haiku-5-5',
      planning: 'anthropic/claude-opus-5-5',
    },
    recommendedRoleReasoningEfforts: { codeReview: 'medium' },
  },
  {
    id: 'moonshotai',
    label: 'Moonshot AI (Kimi)',
    envVarName: 'MOONSHOT_API_KEY',
    defaultRoomoteModel: 'moonshotai/kimi-k2.7-code',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Paste an Open Platform key from platform.kimi.ai. Kimi for Coding membership keys will not work here — use Kimi for Coding instead.',
      href: 'https://platform.kimi.ai/console/api-keys',
      linkLabel: 'Open Kimi API Platform keys',
    },
    suggestedTaskModels: mapRecommendedTaskModels({
      'kimi-k3-1-pro': 'moonshotai/kimi-k3.1-pro',
      'kimi-k3-1-pro-highspeed': 'moonshotai/kimi-k3.1-pro-highspeed',
      'kimi-k3': 'moonshotai/kimi-k3',
      'kimi-k2-7-code': 'moonshotai/kimi-k2.7-code',
    }),
    recommendedRoleModels: {
      vision: 'moonshotai/kimi-k3',
      codeReview: 'moonshotai/kimi-k3',
      planning: 'moonshotai/kimi-k3',
    },
  },
  {
    id: 'kimi-for-coding',
    label: 'Kimi for Coding',
    envVarName: 'KIMI_API_KEY',
    envVarLabel: 'Kimi for Coding API key',
    defaultRoomoteModel: 'kimi-for-coding/k3',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Create a key in the Kimi Code console after activating membership. Do not use a platform.kimi.ai / Moonshot Open Platform key here.',
      href: 'https://www.kimi.com/code/console',
      linkLabel: 'Open Kimi Code console',
    },
    suggestedTaskModels: mapRecommendedTaskModels({
      'kimi-k3-1-pro': 'kimi-for-coding/k3.1-pro',
      'kimi-k3-1-pro-highspeed': 'kimi-for-coding/k3.1-pro-highspeed',
      'kimi-k3': 'kimi-for-coding/k3',
    }),
    recommendedRoleModels: {
      helper: 'kimi-for-coding/kimi-for-coding',
      vision: 'kimi-for-coding/k3',
      codeReview: 'kimi-for-coding/k3',
      explore: 'kimi-for-coding/kimi-for-coding',
      planning: 'kimi-for-coding/k3',
    },
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    envVarName: 'MINIMAX_API_KEY',
    defaultRoomoteModel: 'minimax/MiniMax-M3',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'minimax-m3': 'minimax/MiniMax-M3',
    }),
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    envVarName: 'OPENCODE_API_KEY',
    defaultRoomoteModel: 'opencode/gpt-5.6-luna',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-2': 'opencode/claude-fable-5-2',
      'claude-haiku-5-5': 'opencode/claude-haiku-5-5',
      'claude-opus-5-5': 'opencode/claude-opus-5-5',
      'claude-sonnet-5-5': 'opencode/claude-sonnet-5-5',
      'gpt-6-astra': 'opencode/gpt-6-astra',
      'gpt-6-2-astra': 'opencode/gpt-6.2-astra',
      'gpt-5-6-sol': 'opencode/gpt-5.6-sol',
      'gpt-6-sol': 'opencode/gpt-6-sol',
      'gpt-6-1-sol': 'opencode/gpt-6.1-sol',
      'gpt-6-2-sol': 'opencode/gpt-6.2-sol',
      'gpt-5-6-terra': 'opencode/gpt-5.6-terra',
      'gpt-5-6-luna': 'opencode/gpt-5.6-luna',
      'gpt-6-luna': 'opencode/gpt-6-luna',
      'gemini-3-8-flash': 'opencode/gemini-3.8-flash',
      'deepseek-v4-pro-0813': 'opencode/deepseek-v4-pro',
      'glm-5-2': 'opencode/glm-5.2',
      'kimi-k3': 'opencode/kimi-k3',
      'kimi-k2-7-code': 'opencode/kimi-k2.7-code',
      'minimax-m3': 'opencode/minimax-m3',
      'grok-4-7': 'opencode/grok-4.7',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'opencode/gpt-5.6-luna',
      recommendedCodingModelId: 'opencode/gpt-5.6-terra',
      recommendedRoleModels: {
        helper: 'opencode/gemini-3.8-flash',
        vision: 'opencode/claude-sonnet-5-5',
        codeReview: 'opencode/claude-sonnet-5-5',
        explore: 'opencode/gemini-3.8-flash',
        planning: 'opencode/claude-opus-5-5',
      },
      recommendedRoleReasoningEfforts: { codeReview: 'medium' },
    }),
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    envVarName: OPENCODE_GO_API_KEY_ENV_VAR_NAME,
    credentialHelp: {
      text: 'Subscribe to OpenCode Go and copy the API key from your OpenCode account.',
      href: 'https://opencode.ai/auth',
      linkLabel: 'Open OpenCode account',
    },
    defaultRoomoteModel: 'opencode-go/gpt-5.6-luna',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-haiku-5-5': 'opencode-go/claude-haiku-5-5',
      'deepseek-v4-1-flash': 'opencode-go/deepseek-v4.1-flash',
      'deepseek-v4-pro-0813': 'opencode-go/deepseek-v4-pro',
      'glm-5-3-flash': 'opencode-go/glm-5.3-flash',
      'glm-5-3': 'opencode-go/glm-5.3',
      'grok-4-7': 'opencode-go/grok-4.7',
      'kimi-k2-7-code': 'opencode-go/kimi-k2.7-code',
      'kimi-k3-1-pro': 'opencode-go/kimi-k3.1-pro',
      'kimi-k3': 'opencode-go/kimi-k3',
      'minimax-m3': 'opencode-go/minimax-m3',
      'qwen3-8-max': 'opencode-go/qwen3.8-max',
      'gpt-5-6-luna': 'opencode-go/gpt-5.6-luna',
      'gpt-6-luna': 'opencode-go/gpt-6-luna',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'opencode-go/gpt-5.6-luna',
      recommendedCodingModelId: 'opencode-go/glm-5.3',
      recommendedRoleModels: {
        helper: 'opencode-go/gpt-5.6-luna',
        vision: 'opencode-go/gpt-5.6-luna',
        codeReview: 'opencode-go/minimax-m3',
        explore: 'opencode-go/deepseek-v4.1-flash',
        planning: 'opencode-go/qwen3.8-max',
      },
    }),
  },
  {
    id: 'amazon-bedrock',
    label: 'Amazon Bedrock',
    envVarName: 'AWS_BEARER_TOKEN_BEDROCK',
    envVarLabel: 'API key',
    credentialHelp: {
      text: 'Paste a key generated from the Bedrock API-key console. The same regional key serves native Bedrock and Mantle models.',
      href: 'https://us-east-1.console.aws.amazon.com/bedrock-mantle/api-keys',
      linkLabel: 'Open AWS Bedrock API keys',
    },
    additionalEnvFields: [
      {
        envVarName: 'AWS_REGION',
        label: 'AWS region',
        secret: false,
        required: false,
        placeholder: 'us-east-1',
      },
    ],
    defaultRoomoteModel: 'bedrock-mantle/openai.gpt-5.6-luna',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-2': 'bedrock-mantle/anthropic.claude-fable-5-2',
      'claude-haiku-5-5': 'bedrock-mantle/anthropic.claude-haiku-5-5',
      'claude-opus-5-5': 'bedrock-mantle/anthropic.claude-opus-5-5',
      'claude-sonnet-5-5': 'bedrock-mantle/global.anthropic.claude-sonnet-5-5',
      'gpt-5-6-sol': 'bedrock-mantle/openai.gpt-5.6-sol',
      'gpt-6-sol': 'bedrock-mantle/openai.gpt-6-sol',
      'gpt-6-1-sol': 'bedrock-mantle/openai.gpt-6.1-sol',
      'gpt-6-2-sol': 'bedrock-mantle/openai.gpt-6.2-sol',
      'gpt-5-6-terra': 'bedrock-mantle/openai.gpt-5.6-terra',
      'gpt-5-6-luna': 'bedrock-mantle/openai.gpt-5.6-luna',
      'gpt-6-luna': 'bedrock-mantle/openai.gpt-6-luna',
    }),
    recommendedPresets: buildDefaultAndRecommendedModelPresets({
      defaultModelId: 'bedrock-mantle/openai.gpt-5.6-luna',
      recommendedCodingModelId:
        'bedrock-mantle/global.anthropic.claude-sonnet-5-5',
      recommendedRoleModels: {
        helper: 'bedrock-mantle/anthropic.claude-haiku-5-5',
        codeReview: 'bedrock-mantle/global.anthropic.claude-sonnet-5-5',
        explore: 'bedrock-mantle/anthropic.claude-haiku-5-5',
        planning: 'bedrock-mantle/anthropic.claude-opus-5-5',
      },
      recommendedRoleReasoningEfforts: { codeReview: 'medium' },
    }),
  },
  {
    id: 'google',
    label: 'Google Gemini',
    envVarName: 'GEMINI_API_KEY',
    defaultRoomoteModel: 'google/gemini-3.8-flash',
    authKind: 'api-key',
    suggestedTaskModels: mapRecommendedTaskModels({
      'gemini-3-8-flash': 'google/gemini-3.8-flash',
    }),
  },
  {
    id: 'xai',
    label: 'xAI',
    envVarName: 'XAI_API_KEY',
    defaultRoomoteModel: 'xai/grok-4.7',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Paste an xAI API key from the console.',
      href: 'https://console.x.ai',
      linkLabel: 'xAI console',
    },
    suggestedTaskModels: mapRecommendedTaskModels({
      'grok-4-7': 'xai/grok-4.7',
    }),
  },
  {
    id: 'zai',
    label: 'Z.AI',
    envVarName: 'ZAI_API_KEY',
    defaultRoomoteModel: 'zai/glm-5.3',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Paste a platform API key for the selected region. International keys come from the Z.AI API console; China keys come from the Zhipu / BigModel console. Coding Plan membership keys belong on Z.AI Coding Plan, not here.',
      href: 'https://z.ai/manage-apikey/apikey-list',
      linkLabel: 'Open Z.AI API keys',
    },
    additionalEnvFields: [
      {
        envVarName: 'ZAI_REGION',
        label: 'Region',
        secret: false,
        required: true,
        options: ZAI_REGION_OPTIONS,
      },
    ],
    suggestedTaskModels: mapRecommendedTaskModels({
      'glm-5-3-flash': 'zai/glm-5.3-flash',
      'glm-5-3': 'zai/glm-5.3',
    }),
    recommendedRoleModels: {
      vision: 'zai/glm-5v-turbo',
    },
  },
  {
    id: 'zai-coding-plan',
    label: 'Z.AI Coding Plan',
    envVarName: 'ZAI_CODING_PLAN_API_KEY',
    envVarLabel: 'Z.AI Coding Plan API key',
    defaultRoomoteModel: 'zai-coding-plan/glm-5.3',
    authKind: 'api-key',
    credentialHelp: {
      text: 'Paste a Coding Plan API key for the selected region. Do not use a general platform API key here.',
      href: 'https://docs.z.ai/devpack/overview',
      linkLabel: 'Open Z.AI Coding Plan docs',
    },
    additionalEnvFields: [
      {
        envVarName: 'ZAI_CODING_PLAN_REGION',
        label: 'Region',
        secret: false,
        required: true,
        options: ZAI_REGION_OPTIONS,
      },
    ],
    suggestedTaskModels: mapRecommendedTaskModels({
      'glm-5-3-flash': 'zai-coding-plan/glm-5.3-flash',
      'glm-5-3': 'zai-coding-plan/glm-5.3',
    }),
    recommendedRoleModels: {
      vision: 'zai-coding-plan/glm-5.3-flash',
    },
  },
  {
    id: 'github-copilot',
    label: 'GitHub Copilot',
    envVarName: undefined,
    credentialHelp: {
      text: 'Connect a GitHub account with an active Copilot plan.',
      href: 'https://docs.github.com/en/copilot',
      linkLabel: 'GitHub Copilot docs',
    },
    defaultRoomoteModel: 'github-copilot/gpt-5.6-luna',
    authKind: 'oauth',
    suggestedTaskModels: mapRecommendedTaskModels({
      'claude-fable-5-1': 'github-copilot/claude-fable-5.1',
      'claude-fable-5': 'github-copilot/claude-fable-5',
      'claude-haiku-4-5': 'github-copilot/claude-haiku-4.5',
      'claude-opus-5-5': 'github-copilot/claude-opus-5.5',
      'gpt-6-astra': 'github-copilot/gpt-6-astra',
      'gpt-6-2-astra': 'github-copilot/gpt-6.2-astra',
      'gpt-5-6-sol': 'github-copilot/gpt-5.6-sol',
      'gpt-6-sol': 'github-copilot/gpt-6-sol',
      'gpt-6-1-sol': 'github-copilot/gpt-6.1-sol',
      'gpt-6-2-sol': 'github-copilot/gpt-6.2-sol',
      'gpt-5-6-terra': 'github-copilot/gpt-5.6-terra',
      'gpt-5-6-luna': 'github-copilot/gpt-5.6-luna',
      'gpt-6-luna': 'github-copilot/gpt-6-luna',
      'kimi-k3': 'github-copilot/kimi-k3',
      'kimi-k2-7-code': 'github-copilot/kimi-k2.7-code',
    }),
    recommendedPresets: [
      buildLunaDefaultModelPreset('github-copilot/gpt-5.6-luna'),
      {
        id: 'default',
        label: 'Recommended',
        roles: buildRecommendedCodingPresetRoles(
          'github-copilot/gpt-6-luna',
          'medium',
        ),
      },
    ],
  },
  {
    id: OPENAI_COMPATIBLE_PROVIDER_ID,
    label: 'OpenAI-compatible',
    envVarName: 'OPENAI_COMPATIBLE_BASE_URL',
    envVarLabel: 'Endpoint URL',
    additionalEnvFields: [
      {
        envVarName: 'OPENAI_COMPATIBLE_PROTOCOL',
        label: 'API protocol',
        secret: false,
        required: false,
        options: OPENAI_COMPATIBLE_PROTOCOL_OPTIONS,
      },
      {
        envVarName: 'OPENAI_COMPATIBLE_API_KEY',
        label: 'API key',
        secret: true,
        required: false,
      },
    ],
    defaultRoomoteModel: '',
    authKind: 'endpoint',
    suggestedTaskModels: [],
    dynamicModels: true,
    allowMultipleConnections: true,
  },
  {
    id: 'litellm',
    label: 'LiteLLM',
    envVarName: 'LITELLM_BASE_URL',
    envVarLabel: 'Endpoint URL',
    additionalEnvFields: [
      {
        envVarName: 'LITELLM_API_KEY',
        label: 'API key',
        secret: true,
        required: true,
      },
    ],
    defaultRoomoteModel: '',
    authKind: 'endpoint',
    suggestedTaskModels: [],
    dynamicModels: true,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    envVarName: 'OLLAMA_BASE_URL',
    envVarLabel: 'Endpoint URL',
    defaultRoomoteModel: '',
    authKind: 'endpoint',
    suggestedTaskModels: [],
    dynamicModels: true,
  },
  {
    id: 'vllm',
    label: 'vLLM',
    envVarName: 'VLLM_BASE_URL',
    envVarLabel: 'Endpoint URL',
    additionalEnvFields: [
      {
        envVarName: 'VLLM_API_KEY',
        label: 'API key',
        secret: true,
        required: false,
      },
    ],
    defaultRoomoteModel: '',
    authKind: 'endpoint',
    suggestedTaskModels: [],
    dynamicModels: true,
  },
  {
    id: CHATGPT_SUBSCRIPTION_PROVIDER_ID,
    label: 'ChatGPT (subscription)',
    envVarName: undefined,
    defaultRoomoteModel: 'openai/gpt-5.6-luna',
    authKind: 'oauth',
    suggestedTaskModels: mapRecommendedTaskModels({
      'gpt-6-astra': 'openai/gpt-6-astra',
      'gpt-6-2-astra': 'openai/gpt-6.2-astra',
      'gpt-5-6-sol': 'openai/gpt-5.6-sol',
      'gpt-6-sol': 'openai/gpt-6-sol',
      'gpt-6-1-sol': 'openai/gpt-6.1-sol',
      'gpt-6-2-sol': 'openai/gpt-6.2-sol',
      'gpt-6-1-terra': 'openai/gpt-6.1-terra',
      'gpt-5-6-terra': 'openai/gpt-5.6-terra',
      'gpt-5-6-luna': 'openai/gpt-5.6-luna',
      'gpt-6-luna': 'openai/gpt-6-luna',
    }),
    recommendedPresets: OPENAI_RECOMMENDED_MODEL_PRESETS,
  },
  {
    id: XAI_SUBSCRIPTION_PROVIDER_ID,
    label: 'xAI (Grok subscription)',
    envVarName: undefined,
    defaultRoomoteModel: 'xai/grok-4.7',
    authKind: 'oauth',
    suggestedTaskModels: mapRecommendedTaskModels({
      'grok-4-7': 'xai/grok-4.7',
    }),
  },
] as const satisfies readonly SetupModelProviderDescriptor[];

const EXTRA_MODEL_PROVIDER_ENV_KEYS_BY_PROVIDER = {
  'bedrock-mantle': ['AWS_BEARER_TOKEN_BEDROCK', 'AWS_REGION'],
  gemini: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
  google: ['GOOGLE_GENERATIVE_AI_API_KEY'],
} as const satisfies Record<string, readonly string[]>;

export function getSetupModelProviderEnvVarNames(
  provider: Pick<
    SetupModelProviderDescriptor,
    'envVarName' | 'additionalEnvFields'
  >,
): string[] {
  return [
    ...(provider.envVarName ? [provider.envVarName] : []),
    ...getSetupModelProviderAdditionalEnvFields(provider).map(
      (field) => field.envVarName,
    ),
  ];
}

export function getSetupModelProviderAdditionalEnvFields(provider: {
  readonly [key: string]: unknown;
  additionalEnvFields?: readonly SetupModelProviderEnvField[];
}): readonly SetupModelProviderEnvField[] {
  return provider.additionalEnvFields ?? [];
}

export function getDefaultAdditionalEnvValues(
  fields: readonly SetupModelProviderEnvField[],
  values: Record<string, string> = {},
): Record<string, string> {
  const seeded = { ...values };

  for (const field of fields) {
    if (
      field.options &&
      field.options.length > 0 &&
      !seeded[field.envVarName]?.trim()
    ) {
      seeded[field.envVarName] = field.options[0]!.value;
    }
  }

  return seeded;
}

function getSetupModelProviderRequiredEnvVarNames(
  provider: Pick<
    SetupModelProviderDescriptor,
    'envVarName' | 'additionalEnvFields'
  >,
): string[] {
  return [
    ...(provider.envVarName ? [provider.envVarName] : []),
    ...getSetupModelProviderAdditionalEnvFields(provider)
      .filter((field) => field.required)
      .map((field) => field.envVarName),
  ];
}

const MODEL_PROVIDER_ENV_KEYS_BY_PROVIDER = new Map<string, readonly string[]>(
  [
    ...SETUP_MODEL_PROVIDER_CATALOG.map(
      (provider) =>
        [
          provider.id as string,
          getSetupModelProviderEnvVarNames(provider),
        ] as const,
    ),
    ...Object.entries(EXTRA_MODEL_PROVIDER_ENV_KEYS_BY_PROVIDER),
  ].reduce((byProvider, [providerId, envKeys]) => {
    byProvider.set(providerId, [
      ...new Set([...(byProvider.get(providerId) ?? []), ...envKeys]),
    ]);
    return byProvider;
  }, new Map<string, readonly string[]>()),
);

export const DEFAULT_MODEL_PROVIDER_ENV_KEYS: readonly string[] = [
  ...new Set([...MODEL_PROVIDER_ENV_KEYS_BY_PROVIDER.values()].flat()),
];

const MODEL_PROVIDER_NON_SECRET_ENV_VAR_NAMES: ReadonlySet<string> = new Set(
  SETUP_MODEL_PROVIDER_CATALOG.flatMap((provider) =>
    getSetupModelProviderAdditionalEnvFields(provider)
      .filter((field) => !field.secret)
      .map((field) => field.envVarName),
  ),
);

export const DEFAULT_MODEL_PROVIDER_CREDENTIAL_ENV_VAR_NAMES: readonly string[] =
  DEFAULT_MODEL_PROVIDER_ENV_KEYS.filter(
    (name) => !MODEL_PROVIDER_NON_SECRET_ENV_VAR_NAMES.has(name),
  );

export const REASONING_EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
} satisfies Record<ReasoningEffort, string>;

export const REASONING_EFFORT_OPTIONS = REASONING_EFFORT_VALUES.map(
  (value) => ({
    value,
    label: REASONING_EFFORT_LABELS[value],
  }),
);

const SETUP_MODEL_PROVIDER_BY_ID = new Map<
  BuiltinSetupModelProviderId,
  SetupModelProviderDescriptor
>(
  SETUP_MODEL_PROVIDER_CATALOG.map((provider) => [
    provider.id as BuiltinSetupModelProviderId,
    provider,
  ]),
);

function buildOpenAiCompatibleSetupDescriptor(
  instance: OpenAiCompatibleProviderInstance,
): SetupModelProviderDescriptor {
  const base = SETUP_MODEL_PROVIDER_BY_ID.get(OPENAI_COMPATIBLE_PROVIDER_ID)!;

  return {
    ...base,
    id: instance.id as SetupModelProviderId,
    label: instance.label,
    envVarName: instance.baseUrlEnvVarName,
    additionalEnvFields: [
      {
        envVarName: instance.protocolEnvVarName,
        label: 'API protocol',
        secret: false,
        required: false,
        options: OPENAI_COMPATIBLE_PROTOCOL_OPTIONS,
      },
      {
        envVarName: instance.apiKeyEnvVarName,
        label: 'API key',
        secret: true,
        required: false,
      },
      ...(instance.labelEnvVarName
        ? [
            {
              envVarName: instance.labelEnvVarName,
              label: 'Connection name',
              secret: false,
              required: false,
            } satisfies SetupModelProviderEnvField,
          ]
        : []),
    ],
  };
}

export function isSetupModelProviderId(
  value: string,
): value is SetupModelProviderId {
  if (SETUP_MODEL_PROVIDER_BY_ID.has(value as BuiltinSetupModelProviderId)) {
    return true;
  }

  return isOpenAiCompatibleProviderId(value);
}

type DeploymentModelFields = {
  [Role in TaskModelRole as (typeof TASK_MODEL_ROLE_DESCRIPTORS)[Role]['modelConfigKey']]:
    | string
    | null;
};

type DeploymentReasoningFields = {
  [Role in TaskModelRole as (typeof TASK_MODEL_ROLE_DESCRIPTORS)[Role]['reasoningConfigKey']]: ReasoningEffort | null;
};

export type DeploymentModelConfig = DeploymentModelFields &
  DeploymentReasoningFields;

export const DEFAULT_MODEL_ROLE_REASONING_EFFORTS = Object.fromEntries(
  TASK_MODEL_ROLES.map((role) => [
    role,
    TASK_MODEL_ROLE_DESCRIPTORS[role].defaultReasoningEffort,
  ]),
) as Record<TaskModelRole, ReasoningEffort>;

export const TASK_MODEL_OVERRIDE_ROLE_ENV_VARS = Object.fromEntries(
  TASK_MODEL_OVERRIDE_ROLES.map((role) => {
    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    return [
      role,
      {
        model: descriptor.modelEnvVar,
        reasoningEffort: descriptor.reasoningEnvVar,
      },
    ];
  }),
) as Record<TaskModelOverrideRole, { model: string; reasoningEffort: string }>;

export function buildTaskModelRoleOverrideEnv(
  overrides: TaskModelRoleOverrides | null | undefined,
): Record<string, string> {
  const env: Record<string, string> = {};

  if (!overrides) {
    return env;
  }

  for (const role of TASK_MODEL_OVERRIDE_ROLES) {
    const override = overrides[role];

    if (!override) {
      continue;
    }

    const envVarNames = TASK_MODEL_OVERRIDE_ROLE_ENV_VARS[role];

    if (override.model?.trim()) {
      env[envVarNames.model] = override.model.trim();
    }

    if (override.reasoningEffort) {
      env[envVarNames.reasoningEffort] = override.reasoningEffort;
    }
  }

  return env;
}

function cloneRecommendedModelPreset(
  preset: RecommendedModelPreset,
): RecommendedModelPreset {
  return {
    ...preset,
    roles: Object.fromEntries(
      Object.entries(preset.roles).map(([role, config]) => [
        role,
        config ? { ...config } : config,
      ]),
    ) as RecommendedModelPreset['roles'],
  };
}

export function getRecommendedModelPresets(
  provider: Pick<
    SetupModelProviderDescriptor,
    | 'defaultRoomoteModel'
    | 'recommendedPresets'
    | 'recommendedRoleModels'
    | 'recommendedRoleReasoningEfforts'
  >,
): readonly RecommendedModelPreset[] {
  if (provider.recommendedPresets?.length) {
    return provider.recommendedPresets.map(cloneRecommendedModelPreset);
  }

  return [
    buildLegacyRecommendedModelPreset({
      defaultModelId: provider.defaultRoomoteModel,
      recommendedRoleModels: provider.recommendedRoleModels ?? {},
      recommendedRoleReasoningEfforts: provider.recommendedRoleReasoningEfforts,
      defaultPreset: true,
    }),
  ];
}

export function getDefaultRecommendedModelPreset(
  provider: Pick<
    SetupModelProviderDescriptor,
    | 'defaultRoomoteModel'
    | 'recommendedPresets'
    | 'recommendedRoleModels'
    | 'recommendedRoleReasoningEfforts'
  >,
): RecommendedModelPreset {
  const presets = getRecommendedModelPresets(provider);
  return presets.find((preset) => preset.default) ?? presets[0]!;
}

export type SetupModelProviderStatus = SetupModelProviderDescriptor & {
  runtimeApiKeySatisfied: boolean;
  savedApiKeySatisfied: boolean;
  additionalEnvValues: Record<string, string>;
};

export type SetupModelStatus = {
  runtimeRoomoteModel: string | null;
  runtimeRoomoteModelSatisfied: boolean;
  runtimeProviderId: string | null;
  persistedRoomoteModel: string | null;
  persistedProviderId: SetupModelProviderId | null;
  preselectedProvider: SetupModelProviderId;
  providers: SetupModelProviderStatus[];
  setupSatisfied: boolean;
  setupSatisfiedByRuntimeEnv: boolean;
  chatgptConnected: boolean;
  githubCopilotConnected?: boolean;
  xaiSubscriptionConnected?: boolean;
  xaiApiKeyConnected?: boolean;
  openaiAndChatGptBothConfigured: boolean;
};

export function createEmptyDeploymentModelConfig(): DeploymentModelConfig {
  return Object.fromEntries(
    TASK_MODEL_ROLES.flatMap((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      return [
        [descriptor.modelConfigKey, null],
        [descriptor.reasoningConfigKey, null],
      ];
    }),
  ) as DeploymentModelConfig;
}

export function normalizeDeploymentModelConfig(
  value: Partial<DeploymentModelConfig> | null | undefined,
): DeploymentModelConfig {
  const normalizeEnabledModel = (
    model: string | null | undefined,
  ): string | null => {
    const trimmedModel = normalizeOptionalString(model);
    const normalizedModel = trimmedModel
      ? resolveTaskModelIdAlias(trimmedModel)
      : null;

    return normalizedModel && !isTaskModelIdDisabled(normalizedModel)
      ? normalizedModel
      : null;
  };

  return Object.fromEntries(
    TASK_MODEL_ROLES.flatMap((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      return [
        [
          descriptor.modelConfigKey,
          normalizeEnabledModel(value?.[descriptor.modelConfigKey]),
        ],
        [
          descriptor.reasoningConfigKey,
          normalizeOptionalReasoningEffort(
            value?.[descriptor.reasoningConfigKey],
          ),
        ],
      ];
    }),
  ) as DeploymentModelConfig;
}

export function buildRecommendedDeploymentModelConfig(
  provider: Pick<
    SetupModelProviderDescriptor,
    | 'defaultRoomoteModel'
    | 'recommendedPresets'
    | 'recommendedRoleModels'
    | 'recommendedRoleReasoningEfforts'
  >,
  presetId?: string,
): DeploymentModelConfig {
  const presets = getRecommendedModelPresets(provider);
  const preset = presetId
    ? presets.find((candidate) => candidate.id === presetId)
    : getDefaultRecommendedModelPreset(provider);
  const roles = preset?.roles ?? {};

  return normalizeDeploymentModelConfig(
    Object.fromEntries(
      TASK_MODEL_ROLES.flatMap((role) => {
        const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
        const recommended = roles[role];
        const modelId =
          role === 'coding'
            ? (recommended?.modelId ?? provider.defaultRoomoteModel)
            : recommended?.modelId;

        return [
          [descriptor.modelConfigKey, modelId],
          [descriptor.reasoningConfigKey, recommended?.reasoningEffort],
        ];
      }),
    ),
  );
}

export function normalizeOptionalReasoningEffort(
  value: unknown,
): ReasoningEffort | null {
  return isReasoningEffort(value) ? value : null;
}

export function getReasoningEffortLabel(value: ReasoningEffort): string {
  return REASONING_EFFORT_LABELS[value];
}

export function getSetupModelProvider(
  providerId: SetupModelProviderId | string,
): SetupModelProviderDescriptor {
  const builtin = SETUP_MODEL_PROVIDER_BY_ID.get(
    providerId as BuiltinSetupModelProviderId,
  );

  if (builtin) {
    return builtin;
  }

  const openAiCompatible = getOpenAiCompatibleProviderInstance(providerId);
  if (openAiCompatible) {
    return buildOpenAiCompatibleSetupDescriptor(openAiCompatible);
  }

  return SETUP_MODEL_PROVIDER_CATALOG[0]!;
}

export function getModelProviderLabel(
  providerId: string | null | undefined,
): string {
  if (!providerId) {
    return 'Other';
  }

  const resolvedProviderId =
    providerId === 'bedrock-mantle' ? 'amazon-bedrock' : providerId;
  const builtin = SETUP_MODEL_PROVIDER_BY_ID.get(
    resolvedProviderId as BuiltinSetupModelProviderId,
  );

  if (builtin) {
    return builtin.label;
  }

  const openAiCompatible =
    getOpenAiCompatibleProviderInstance(resolvedProviderId);
  if (openAiCompatible) {
    return openAiCompatible.label;
  }

  return providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

export function getDisplayModelProviderId(
  modelId: string | null | undefined,
  options?: {
    chatgptConnected?: boolean;
    openaiConnected?: boolean;
    xaiSubscriptionConnected?: boolean;
    xaiConnected?: boolean;
  },
): string | null {
  const normalizedModelId = normalizeOptionalString(modelId);

  if (!normalizedModelId) {
    return null;
  }

  const runtimeProviderId = getTaskModelProviderId(normalizedModelId);

  if (runtimeProviderId === 'bedrock-mantle') {
    return 'amazon-bedrock';
  }

  if (
    runtimeProviderId === 'openai' &&
    options?.chatgptConnected &&
    !options?.openaiConnected
  ) {
    return CHATGPT_SUBSCRIPTION_PROVIDER_ID;
  }

  if (
    runtimeProviderId === 'xai' &&
    options?.xaiSubscriptionConnected &&
    !options?.xaiConnected
  ) {
    return XAI_SUBSCRIPTION_PROVIDER_ID;
  }

  return runtimeProviderId;
}

export type DisplayModelProviderGroup<T extends { id: string }> = {
  providerId: string;
  label: string;
  items: T[];
};

const KNOWN_MODEL_PROVIDER_ORDER = SETUP_MODEL_PROVIDER_CATALOG.map(
  (provider) => provider.id as string,
);

export function groupModelsByDisplayProvider<T extends { id: string }>(
  items: T[],
  options?: {
    chatgptConnected?: boolean;
    openaiConnected?: boolean;
    xaiSubscriptionConnected?: boolean;
    xaiConnected?: boolean;
  },
): DisplayModelProviderGroup<T>[] {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const providerId = getDisplayModelProviderId(item.id, options) ?? 'other';
    const groupItems = groups.get(providerId) ?? [];
    groupItems.push(item);
    groups.set(providerId, groupItems);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => {
      const leftIndex = KNOWN_MODEL_PROVIDER_ORDER.indexOf(left);
      const rightIndex = KNOWN_MODEL_PROVIDER_ORDER.indexOf(right);
      const leftOrder =
        leftIndex === -1 ? KNOWN_MODEL_PROVIDER_ORDER.length : leftIndex;
      const rightOrder =
        rightIndex === -1 ? KNOWN_MODEL_PROVIDER_ORDER.length : rightIndex;

      return leftOrder - rightOrder || left.localeCompare(right);
    })
    .map(([providerId, groupItems]) => ({
      providerId,
      label: getModelProviderLabel(providerId),
      items: groupItems,
    }));
}

export function getSetupModelProviderForEnvVarName(
  envVarName: string | null | undefined,
): SetupModelProviderDescriptor | undefined {
  const normalizedName = normalizeOptionalString(envVarName);

  if (!normalizedName) {
    return undefined;
  }

  const catalogMatch = SETUP_MODEL_PROVIDER_CATALOG.find(
    (provider) => provider.envVarName === normalizedName,
  );

  if (catalogMatch) {
    return catalogMatch;
  }

  const openAiCompatible = listOpenAiCompatibleProviderInstancesFromEnvNames([
    normalizedName,
  ])[0];

  return openAiCompatible
    ? buildOpenAiCompatibleSetupDescriptor(openAiCompatible)
    : undefined;
}

export function resolveSetupModelProviderIdFromModel(
  roomoteModel: string | null | undefined,
): SetupModelProviderId | null {
  const normalizedModel = normalizeOptionalString(roomoteModel);

  if (!normalizedModel) {
    return null;
  }

  const [providerId] = normalizedModel.split('/');

  if (!providerId) {
    return null;
  }

  if (providerId === 'bedrock-mantle') {
    return 'amazon-bedrock';
  }

  if (
    SETUP_MODEL_PROVIDER_BY_ID.has(providerId as BuiltinSetupModelProviderId)
  ) {
    return providerId as SetupModelProviderId;
  }

  if (isOpenAiCompatibleProviderId(providerId)) {
    return providerId as SetupModelProviderId;
  }

  return null;
}

export function resolveModelProviderIdFromModel(
  roomoteModel: string | null | undefined,
): string | null {
  const normalizedModel = normalizeOptionalString(roomoteModel);

  if (!normalizedModel) {
    return null;
  }

  const [providerId, modelId] = normalizedModel.split('/');

  if (!providerId || !modelId) {
    return null;
  }

  return providerId;
}

export function parseModelProviderEnvKeys(
  value: string | null | undefined,
): string[] {
  return (
    value
      ?.split(/[,\s]+/u)
      .map((key) => key.trim())
      .filter(Boolean) ?? []
  );
}

export function getModelProviderEnvKeyCandidates(input: {
  providerId: string | null | undefined;
  configuredEnvKeys?: Iterable<string> | string | null | undefined;
}): string[] {
  const normalizedProviderId = normalizeOptionalString(
    input.providerId,
  )?.toLowerCase();
  const configuredEnvKeys =
    typeof input.configuredEnvKeys === 'string'
      ? parseModelProviderEnvKeys(input.configuredEnvKeys)
      : Array.from(input.configuredEnvKeys ?? [])
          .map((key) => normalizeOptionalString(key))
          .filter((key): key is string => key !== null);

  const openAiCompatible =
    normalizedProviderId && isOpenAiCompatibleProviderId(normalizedProviderId)
      ? getOpenAiCompatibleProviderInstance(normalizedProviderId)
      : null;

  return [
    ...new Set([
      ...(normalizedProviderId
        ? (MODEL_PROVIDER_ENV_KEYS_BY_PROVIDER.get(normalizedProviderId) ?? [])
        : []),
      ...(openAiCompatible
        ? [
            openAiCompatible.baseUrlEnvVarName,
            openAiCompatible.apiKeyEnvVarName,
          ]
        : []),
      ...configuredEnvKeys,
    ]),
  ];
}

export function isConfiguredEnvValue(
  value: string | null | undefined,
): value is string {
  return normalizeOptionalString(value) !== null;
}

const GOOGLE_APPLICATION_CREDENTIALS_ENV_VAR_NAME =
  'GOOGLE_APPLICATION_CREDENTIALS';

const MISTRAL_API_KEY_ENV_VAR_NAME = 'MISTRAL_API_KEY';

export const DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES = [
  GOOGLE_APPLICATION_CREDENTIALS_ENV_VAR_NAME,
  MISTRAL_API_KEY_ENV_VAR_NAME,
] as const;

export function collectSetupModelProviderCredentialValues(options: {
  provider: SetupModelProviderDescriptor;
  apiKey?: string | null;
  additionalEnvValues?: Record<string, string> | null;
  isEnvVarSatisfied: (envVarName: string) => boolean;
  action: string;
}): {
  values: Array<{ name: string; value: string }>;
  clearedEnvVarNames: string[];
} {
  const { provider } = options;
  const providerEnvVarName = provider.envVarName;

  if (!providerEnvVarName) {
    throw new Error(
      `${provider.label} provider is missing an API key env var.`,
    );
  }

  const additionalEnvFields = provider.additionalEnvFields ?? [];
  const declaredEnvVarNames = new Set(
    additionalEnvFields.map((field) => field.envVarName),
  );

  for (const name of Object.keys(options.additionalEnvValues ?? {})) {
    if (provider.authKind === 'endpoint' && name === providerEnvVarName) {
      continue;
    }

    if (!declaredEnvVarNames.has(name)) {
      throw new Error(`${provider.label} does not accept a ${name} value.`);
    }
  }

  const nextApiKey = options.apiKey?.trim() ?? '';

  if (!nextApiKey && !options.isEnvVarSatisfied(providerEnvVarName)) {
    throw new Error(
      provider.envVarLabel
        ? `Enter the ${provider.envVarLabel} for ${provider.label} to ${options.action}.`
        : `Enter your ${provider.label} API key to ${options.action}.`,
    );
  }

  const values: Array<{ name: string; value: string }> = nextApiKey
    ? [{ name: providerEnvVarName, value: nextApiKey }]
    : [];
  const clearedEnvVarNames: string[] = [];

  for (const field of additionalEnvFields) {
    const submittedValue = options.additionalEnvValues?.[field.envVarName];
    const value = submittedValue?.trim() ?? '';

    if (value) {
      if (field.options && field.options.length > 0) {
        const allowed = new Set(field.options.map((option) => option.value));
        if (!allowed.has(value)) {
          throw new Error(
            `Enter a valid ${field.label} for ${provider.label} to ${options.action}.`,
          );
        }
      }
      values.push({ name: field.envVarName, value });
    } else if (field.required) {
      if (!options.isEnvVarSatisfied(field.envVarName)) {
        throw new Error(
          `Enter the ${field.label} for ${provider.label} to ${options.action}.`,
        );
      }
    } else if (submittedValue !== undefined) {
      clearedEnvVarNames.push(field.envVarName);
    }
  }

  return { values, clearedEnvVarNames };
}

export function buildSetupModelStatus(input: {
  runtimeEnv?: Partial<Record<string, string | undefined>> | null;
  persistedModelConfig?: Partial<DeploymentModelConfig> | null;
  persistedEnvVarNames?: Iterable<string>;
  persistedEnvVarValues?: Partial<Record<string, string>>;
  selectedProvider?: SetupModelProviderId | null;
  chatgptConnected?: boolean;
  githubCopilotConnected?: boolean;
  xaiSubscriptionConnected?: boolean;
}): SetupModelStatus {
  const runtimeEnv = input.runtimeEnv ?? {};
  const chatgptConnected = Boolean(input.chatgptConnected);
  const githubCopilotConnected = Boolean(input.githubCopilotConnected);
  const xaiSubscriptionConnected = Boolean(input.xaiSubscriptionConnected);
  const persistedModelConfig = normalizeDeploymentModelConfig(
    input.persistedModelConfig,
  );
  const persistedEnvVarNameSet = new Set(
    Array.from(input.persistedEnvVarNames ?? []).map((name) => name.trim()),
  );
  const isLiteLlmConfigured =
    isConfiguredEnvValue(runtimeEnv.LITELLM_BASE_URL) ||
    persistedEnvVarNameSet.has('LITELLM_BASE_URL') ||
    isConfiguredEnvValue(input.persistedEnvVarValues?.LITELLM_BASE_URL);
  const runtimeRoomoteModelRaw = normalizeOptionalString(runtimeEnv.R_MODEL);
  const runtimeRoomoteModel = runtimeRoomoteModelRaw
    ? applyImplicitLiteLlmModelPrefix(
        runtimeRoomoteModelRaw,
        isLiteLlmConfigured,
      )
    : null;
  const runtimeRoomoteModelSatisfied = runtimeRoomoteModel !== null;
  const runtimeProviderId =
    resolveModelProviderIdFromModel(runtimeRoomoteModel);
  const runtimeKnownProviderId =
    resolveSetupModelProviderIdFromModel(runtimeRoomoteModel);
  const persistedRoomoteModel = persistedModelConfig.roomoteModel
    ? applyImplicitLiteLlmModelPrefix(
        persistedModelConfig.roomoteModel,
        isLiteLlmConfigured,
      )
    : null;
  const persistedProviderId = resolveSetupModelProviderIdFromModel(
    persistedRoomoteModel,
  );

  const preselectedProvider =
    runtimeKnownProviderId ??
    input.selectedProvider ??
    persistedProviderId ??
    DEFAULT_SETUP_MODEL_PROVIDER_ID;

  const buildProviderStatus = (
    provider: SetupModelProviderDescriptor,
  ): SetupModelProviderStatus => {
    if (provider.authKind === 'oauth') {
      const oauthConnected =
        provider.id === CHATGPT_SUBSCRIPTION_PROVIDER_ID
          ? chatgptConnected
          : provider.id === 'github-copilot'
            ? githubCopilotConnected
            : provider.id === XAI_SUBSCRIPTION_PROVIDER_ID
              ? xaiSubscriptionConnected
              : false;
      return {
        ...provider,
        additionalEnvValues: {},
        runtimeApiKeySatisfied: false,
        savedApiKeySatisfied: oauthConnected,
      };
    }

    const requiredEnvVarNames =
      getSetupModelProviderRequiredEnvVarNames(provider);
    const hasRequiredEnvVars = requiredEnvVarNames.length > 0;
    const isRuntimeConfigured = (name: string) =>
      !isSettingsOnlyProviderEnvVar(name) &&
      isConfiguredEnvValue(runtimeEnv[name]);
    const isPersisted = (name: string) => persistedEnvVarNameSet.has(name);
    const additionalEnvValues = Object.fromEntries(
      [
        ...(provider.authKind === 'endpoint' && provider.envVarName
          ? [
              {
                envVarName: provider.envVarName,
                secret: false,
              },
            ]
          : []),
        ...getSetupModelProviderAdditionalEnvFields(provider),
      ]
        .filter((field) => !field.secret)
        .map((field) => {
          const runtimeValue = normalizeOptionalString(
            runtimeEnv[field.envVarName],
          );
          const persistedValue = normalizeOptionalString(
            input.persistedEnvVarValues?.[field.envVarName],
          );

          return [field.envVarName, runtimeValue ?? persistedValue];
        })
        .filter((entry): entry is [string, string] => entry[1] !== null),
    );

    const runtimeApiKeySatisfied =
      hasRequiredEnvVars && requiredEnvVarNames.every(isRuntimeConfigured);
    const savedApiKeySatisfied =
      hasRequiredEnvVars &&
      requiredEnvVarNames.every(
        (name) => isPersisted(name) || isRuntimeConfigured(name),
      ) &&
      requiredEnvVarNames.some(isPersisted);
    return {
      ...provider,
      additionalEnvValues,
      runtimeApiKeySatisfied,
      savedApiKeySatisfied,
    };
  };

  const discoveredOpenAiCompatibleIds = new Set(
    listOpenAiCompatibleProviderInstancesFromEnvNames([
      ...persistedEnvVarNameSet,
      ...Object.keys(runtimeEnv).filter((name) =>
        isConfiguredEnvValue(runtimeEnv[name]),
      ),
    ]).map((instance) => instance.id),
  );

  if (
    runtimeKnownProviderId &&
    isOpenAiCompatibleProviderId(runtimeKnownProviderId)
  ) {
    discoveredOpenAiCompatibleIds.add(runtimeKnownProviderId);
  }
  if (
    persistedProviderId &&
    isOpenAiCompatibleProviderId(persistedProviderId)
  ) {
    discoveredOpenAiCompatibleIds.add(persistedProviderId);
  }

  const providersById = new Map<string, SetupModelProviderStatus>();

  for (const provider of SETUP_MODEL_PROVIDER_CATALOG) {
    providersById.set(provider.id, buildProviderStatus(provider));
  }

  for (const providerId of discoveredOpenAiCompatibleIds) {
    if (providersById.has(providerId)) {
      continue;
    }

    const baseInstance = getOpenAiCompatibleProviderInstance(providerId);
    if (!baseInstance) {
      continue;
    }

    const labeledInstance = buildOpenAiCompatibleProviderInstance(
      baseInstance.slug,
      {
        label: baseInstance.labelEnvVarName
          ? (normalizeOptionalString(
              runtimeEnv[baseInstance.labelEnvVarName],
            ) ??
            normalizeOptionalString(
              input.persistedEnvVarValues?.[baseInstance.labelEnvVarName],
            ))
          : null,
      },
    );

    providersById.set(
      labeledInstance.id,
      buildProviderStatus(
        buildOpenAiCompatibleSetupDescriptor(labeledInstance),
      ),
    );
  }

  const providers = [...providersById.values()].filter(
    (provider) =>
      !provider.hidden ||
      provider.runtimeApiKeySatisfied ||
      provider.savedApiKeySatisfied,
  );

  const runtimeProviderStatus = providers.find(
    (provider) => provider.id === runtimeKnownProviderId,
  );
  const persistedProviderStatus = providers.find(
    (provider) => provider.id === persistedProviderId,
  );

  const chatgptCoversOpenAi = chatgptConnected;
  const xaiSubscriptionCoversXai = xaiSubscriptionConnected;
  const openaiRuntimeSatisfied =
    runtimeProviderStatus?.id === 'openai'
      ? runtimeProviderStatus.runtimeApiKeySatisfied || chatgptCoversOpenAi
      : runtimeProviderStatus?.id === 'xai'
        ? runtimeProviderStatus.runtimeApiKeySatisfied ||
          xaiSubscriptionCoversXai
        : (runtimeProviderStatus?.runtimeApiKeySatisfied ?? false);
  const openaiPersistedSatisfied =
    persistedProviderStatus?.id === 'openai'
      ? persistedProviderStatus.savedApiKeySatisfied ||
        persistedProviderStatus.runtimeApiKeySatisfied ||
        chatgptCoversOpenAi
      : persistedProviderStatus?.id === 'xai'
        ? persistedProviderStatus.savedApiKeySatisfied ||
          persistedProviderStatus.runtimeApiKeySatisfied ||
          xaiSubscriptionCoversXai
        : (persistedProviderStatus?.savedApiKeySatisfied ??
          persistedProviderStatus?.runtimeApiKeySatisfied ??
          false);

  const setupSatisfiedByRuntimeEnv =
    runtimeRoomoteModelSatisfied && openaiRuntimeSatisfied;
  const setupSatisfiedByRuntimeModelAndSavedKey =
    runtimeRoomoteModelSatisfied &&
    Boolean(
      runtimeProviderStatus &&
      (runtimeProviderStatus.id === 'openai'
        ? runtimeProviderStatus.savedApiKeySatisfied || chatgptCoversOpenAi
        : runtimeProviderStatus.id === 'xai'
          ? runtimeProviderStatus.savedApiKeySatisfied ||
            xaiSubscriptionCoversXai
          : runtimeProviderStatus.savedApiKeySatisfied),
    );
  const setupSatisfied =
    setupSatisfiedByRuntimeEnv ||
    setupSatisfiedByRuntimeModelAndSavedKey ||
    Boolean(
      persistedRoomoteModel &&
      (openaiPersistedSatisfied ||
        (persistedProviderStatus?.id !== 'openai' &&
          persistedProviderStatus?.id !== 'xai' &&
          (persistedProviderStatus?.savedApiKeySatisfied ||
            persistedProviderStatus?.runtimeApiKeySatisfied))),
    );

  const openaiProvider = providers.find((provider) => provider.id === 'openai');
  const openaiAndChatGptBothConfigured =
    chatgptConnected &&
    Boolean(
      openaiProvider &&
      (openaiProvider.runtimeApiKeySatisfied ||
        openaiProvider.savedApiKeySatisfied),
    );

  const xaiApiKeyConnected = (() => {
    const required = getSetupModelProviderRequiredEnvVarNames(
      getSetupModelProvider('xai'),
    );
    if (required.length === 0) {
      return false;
    }
    const isRuntimeConfigured = (name: string) =>
      isConfiguredEnvValue(runtimeEnv[name]);
    const isPersisted = (name: string) => persistedEnvVarNameSet.has(name);
    return (
      required.every(
        (name) => isPersisted(name) || isRuntimeConfigured(name),
      ) &&
      required.some((name) => isPersisted(name) || isRuntimeConfigured(name))
    );
  })();

  return {
    runtimeRoomoteModel,
    runtimeRoomoteModelSatisfied,
    runtimeProviderId,
    persistedRoomoteModel,
    persistedProviderId,
    preselectedProvider,
    providers,
    setupSatisfied,
    setupSatisfiedByRuntimeEnv,
    chatgptConnected,
    githubCopilotConnected,
    xaiSubscriptionConnected,
    xaiApiKeyConnected,
    openaiAndChatGptBothConfigured,
  };
}

function normalizeOptionalString(
  value: string | null | undefined,
): string | null {
  if (!value) {
    return null;
  }

  const normalizedValue = value.trim();
  return normalizedValue.length > 0 ? normalizedValue : null;
}
