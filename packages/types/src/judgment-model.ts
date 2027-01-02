export const TYPESAFE_API_KEY_ENV_VAR_NAME = 'R_TYPESAFE_API_KEY';

export const JUDGMENT_MODEL_ENV_VAR_NAME = 'R_JUDGMENT_MODEL';

export const JUDGMENT_UPSTREAM_URL_ENV_VAR_NAME = 'R_JUDGMENT_UPSTREAM_URL';

export const JUDGMENT_MODEL_SELECTIONS = [
  'off',
  'roomote',
  'typesafe',
  'openrouter',
  'vercel',
] as const;

export type JudgmentModelSelection = (typeof JUDGMENT_MODEL_SELECTIONS)[number];

export function isJudgmentModelSelection(
  value: unknown,
): value is JudgmentModelSelection {
  return (
    typeof value === 'string' &&
    JUDGMENT_MODEL_SELECTIONS.includes(value as JudgmentModelSelection)
  );
}

export const JUDGMENT_MODEL_SELECTION_LABELS: Record<
  JudgmentModelSelection,
  string
> = {
  off: 'Off',
  roomote: 'Roomote judgment model',
  typesafe: 'Jev via TypeSafe',
  openrouter: 'Jev via OpenRouter',
  vercel: 'Jev via Vercel AI Gateway',
};

export const TYPESAFE_PROVIDER = {
  id: 'typesafe',
  label: 'TypeSafe',
  envVarName: TYPESAFE_API_KEY_ENV_VAR_NAME,
  credentialHelp: {
    label: 'Create a TypeSafe API key',
    url: 'https://typesafe.ai',
  },
} as const;

export function resolveEffectiveJudgmentModelSelection(params: {
  envSelection?: string | null;
  storedSelection?: JudgmentModelSelection | null;
  hasTypeSafeKey: boolean;
}): JudgmentModelSelection {
  if (isJudgmentModelSelection(params.envSelection)) {
    return params.envSelection;
  }

  if (params.storedSelection) {
    return params.storedSelection;
  }

  return params.hasTypeSafeKey ? 'typesafe' : 'off';
}
