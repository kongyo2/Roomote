export const CHATGPT_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CHATGPT_OAUTH_ISSUER = 'https://auth.openai.com';
export const CHATGPT_OAUTH_DEVICE_VERIFICATION_URL = `${CHATGPT_OAUTH_ISSUER}/codex/device`;
export const CHATGPT_OAUTH_TOKEN_ENDPOINT = `${CHATGPT_OAUTH_ISSUER}/oauth/token`;
export const CHATGPT_OAUTH_DEVICE_CODE_ENDPOINT = `${CHATGPT_OAUTH_ISSUER}/api/accounts/deviceauth/usercode`;
export const CHATGPT_OAUTH_DEVICE_TOKEN_ENDPOINT = `${CHATGPT_OAUTH_ISSUER}/api/accounts/deviceauth/token`;
export const CHATGPT_OAUTH_DEVICE_CALLBACK_REDIRECT_URI = `${CHATGPT_OAUTH_ISSUER}/deviceauth/callback`;

export const OPENCODE_AUTH_CONTENT_ENV_VAR_NAME = 'OPENCODE_AUTH_CONTENT';

export const CHATGPT_FAST_MODE_ENV_VAR_NAME = 'R_CHATGPT_FAST_MODE';

export const CHATGPT_OPENCODE_PROVIDER_ID = 'openai';

const CHATGPT_FAST_MODE_MODEL_IDS = new Set([
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6-sol',
  'gpt-6.1-sol',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6-luna',
  'gpt-5.4',
  'gpt-5.5',
  'gpt-5.6',
  'gpt-5.6-terra',
  'gpt-5.6-sol',
  'gpt-5.6-luna',
]);

const CHATGPT_FAST_MODE_SERVICE_TIER = 'priority';

export function mergeOpenCodeChatGptFastModeOptions(
  providerConfig: Record<string, unknown>,
  modelIds: Array<string | undefined>,
): Record<string, unknown> {
  let merged = providerConfig;

  for (const modelId of new Set(modelIds)) {
    if (!modelId?.startsWith(`${CHATGPT_OPENCODE_PROVIDER_ID}/`)) {
      continue;
    }

    const openCodeModelId = modelId.slice(
      CHATGPT_OPENCODE_PROVIDER_ID.length + 1,
    );
    if (!CHATGPT_FAST_MODE_MODEL_IDS.has(openCodeModelId)) {
      continue;
    }

    const providerEntry = asRecord(merged[CHATGPT_OPENCODE_PROVIDER_ID]);
    const models = asRecord(providerEntry.models);
    const model = asRecord(models[openCodeModelId]);
    const options = asRecord(model.options);

    merged = {
      ...merged,
      [CHATGPT_OPENCODE_PROVIDER_ID]: {
        ...providerEntry,
        models: {
          ...models,
          [openCodeModelId]: {
            ...model,
            options: {
              ...options,
              serviceTier: CHATGPT_FAST_MODE_SERVICE_TIER,
            },
          },
        },
      },
    };
  }

  return merged;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export const CHATGPT_REFRESH_SAFETY_MARGIN_MS = 10 * 60 * 1000;

export const CHATGPT_DEFAULT_ACCESS_TOKEN_TTL_MS = 3600 * 1000;

export const CHATGPT_DEVICE_CODE_DEFAULT_TTL_MS = 900 * 1000;

export const CHATGPT_POLL_SLOW_DOWN_MS = 5_000;

export const CHATGPT_DEVICE_AUTH_PENDING_ERROR_CODE =
  'deviceauth_authorization_pending';

export const CHATGPT_DEVICE_AUTH_NOT_FOUND_ERROR_CODE = 'deviceauth_not_found';
