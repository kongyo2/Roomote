export type SuggestedTaskModel = {
  id: string;
  displayName: string;
  family?: string;
};

type RecommendedTaskModel = {
  id: string;
  displayName: string;
  family: string;
};

export const RECOMMENDED_TASK_MODELS = [
  {
    id: 'claude-fable-5-2',
    displayName: 'Claude Fable 5.2',
    family: 'Fable',
  },
  {
    id: 'claude-fable-5-1',
    displayName: 'Claude Fable 5.1',
    family: 'Fable',
  },
  { id: 'claude-fable-5', displayName: 'Claude Fable 5', family: 'Fable' },
  { id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5', family: 'Haiku' },
  { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5', family: 'Haiku' },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', family: 'Opus' },
  {
    id: 'claude-sonnet-5-5',
    displayName: 'Claude Sonnet 5.5',
    family: 'Sonnet',
  },
  { id: 'gpt-6-astra', displayName: 'GPT-6 Astra', family: 'GPT' },
  { id: 'gpt-6-2-astra', displayName: 'GPT-6.2 Astra', family: 'GPT' },
  { id: 'gpt-5-6-sol', displayName: 'GPT 5.6 Sol', family: 'GPT' },
  { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', family: 'GPT' },
  { id: 'gpt-6-1-sol', displayName: 'GPT-6.1 Sol', family: 'GPT' },
  { id: 'gpt-6-2-sol', displayName: 'GPT-6.2 Sol', family: 'GPT' },
  { id: 'gpt-6-1-terra', displayName: 'GPT-6.1 Terra', family: 'GPT' },
  { id: 'gpt-5-6-terra', displayName: 'GPT 5.6 Terra', family: 'GPT' },
  { id: 'gpt-5-6-luna', displayName: 'GPT 5.6 Luna', family: 'GPT' },
  { id: 'gpt-6-luna', displayName: 'GPT-6 Luna', family: 'GPT' },
  {
    id: 'gemini-3-8-flash',
    displayName: 'Gemini 3.8 Flash',
    family: 'Gemini',
  },
  {
    id: 'deepseek-v4-1-flash',
    displayName: 'DeepSeek V4.1 Flash',
    family: 'DeepSeek',
  },
  {
    id: 'deepseek-v4-pro-0813',
    displayName: 'DeepSeek V4 Pro 0813',
    family: 'DeepSeek',
  },
  { id: 'glm-5-3-flash', displayName: 'GLM 5.3 Flash', family: 'GLM' },
  { id: 'glm-5-3', displayName: 'GLM 5.3', family: 'GLM' },
  { id: 'glm-5-2', displayName: 'GLM 5.2', family: 'GLM' },
  { id: 'kimi-k3-1-pro', displayName: 'Kimi K3.1 Pro', family: 'Kimi' },
  {
    id: 'kimi-k3-1-pro-highspeed',
    displayName: 'Kimi K3.1 Pro Highspeed',
    family: 'Kimi',
  },
  { id: 'kimi-k3', displayName: 'Kimi K3', family: 'Kimi' },
  { id: 'kimi-k2-7-code', displayName: 'Kimi K2.7 Code', family: 'Kimi' },
  { id: 'qwen3-8-max', displayName: 'Qwen3.8 Max', family: 'Qwen' },
  { id: 'minimax-m3', displayName: 'MiniMax M3', family: 'Minimax' },
  { id: 'grok-4-7', displayName: 'Grok 4.7', family: 'Grok' },
] as const satisfies readonly RecommendedTaskModel[];

export type RecommendedTaskModelId =
  (typeof RECOMMENDED_TASK_MODELS)[number]['id'];

export type RecommendedTaskModelSlugMap = Partial<
  Record<RecommendedTaskModelId, string>
>;

export function mapRecommendedTaskModels(
  slugByModel: RecommendedTaskModelSlugMap,
): RecommendedTaskModel[] {
  return RECOMMENDED_TASK_MODELS.flatMap((model) => {
    const id = slugByModel[model.id];

    return id
      ? [{ id, displayName: model.displayName, family: model.family }]
      : [];
  });
}

export const OPENROUTER_RECOMMENDED_TASK_MODEL_SLUGS = {
  'claude-fable-5-2': 'openrouter/anthropic/claude-fable-5.2',
  'claude-haiku-5-5': 'openrouter/anthropic/claude-haiku-5.5',
  'claude-opus-5-5': 'openrouter/anthropic/claude-opus-5.5',
  'claude-sonnet-5-5': 'openrouter/anthropic/claude-sonnet-5.5',
  'gpt-6-astra': 'openrouter/openai/gpt-6-astra',
  'gpt-6-2-astra': 'openrouter/openai/gpt-6.2-astra',
  'gpt-5-6-sol': 'openrouter/openai/gpt-5.6-sol',
  'gpt-6-sol': 'openrouter/openai/gpt-6-sol',
  'gpt-6-1-sol': 'openrouter/openai/gpt-6.1-sol',
  'gpt-6-2-sol': 'openrouter/openai/gpt-6.2-sol',
  'gpt-6-1-terra': 'openrouter/openai/gpt-6.1-terra',
  'gpt-5-6-terra': 'openrouter/openai/gpt-5.6-terra',
  'gpt-5-6-luna': 'openrouter/openai/gpt-5.6-luna',
  'gpt-6-luna': 'openrouter/openai/gpt-6-luna',
  'gemini-3-8-flash': 'openrouter/google/gemini-3.8-flash',
  'deepseek-v4-1-flash': 'openrouter/deepseek/deepseek-v4.1-flash',
  'deepseek-v4-pro-0813': 'openrouter/deepseek/deepseek-v4-pro-0813',
  'glm-5-3-flash': 'openrouter/z-ai/glm-5.3-flash',
  'glm-5-3': 'openrouter/z-ai/glm-5.3',
  'kimi-k3-1-pro': 'openrouter/moonshotai/kimi-k3.1-pro',
  'kimi-k3': 'openrouter/moonshotai/kimi-k3',
  'kimi-k2-7-code': 'openrouter/moonshotai/kimi-k2.7-code',
  'qwen3-8-max': 'openrouter/qwen/qwen3.8-max-0902',
  'minimax-m3': 'openrouter/minimax/minimax-m3',
  'grok-4-7': 'openrouter/x-ai/grok-4.7',
} as const satisfies RecommendedTaskModelSlugMap;
