import {
  CONTROL_PLANE_ENV_VAR_NAMES,
  DEFAULT_MODEL_PROVIDER_ENV_KEYS,
  SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
  SOURCE_CONTROL_ACCESS_TOKEN_ENV_VARS,
  getSourceControlTokenEnvVars,
  parseModelProviderEnvKeys,
} from '@roomote/types';

const HELPER_BLOCKED_ENV_KEY_PREFIXES = [
  'R_BRAIN_',
  'R_GBRAIN_',
  'GBRAIN_',
  'SERVICE_PASSWORD_',
  'SERVICE_BASE64_',
  'ROOMOTE_SERVICE_TOKEN_',
] as const;

const HELPER_BLOCKED_ENV_KEYS: ReadonlySet<string> = new Set([
  SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
  ...getSourceControlTokenEnvVars(),
  ...SOURCE_CONTROL_ACCESS_TOKEN_ENV_VARS,
  'ROOMOTE_CLOUD_TOKEN',
  'AUTH_TOKEN',
  'NGROK_AUTH_TOKEN',
]);

function isBlockedHelperEnvKey(key: string): boolean {
  return (
    CONTROL_PLANE_ENV_VAR_NAMES.has(key) ||
    HELPER_BLOCKED_ENV_KEYS.has(key) ||
    HELPER_BLOCKED_ENV_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
    hasSensitiveSuffix(key)
  );
}

function hasSensitiveSuffix(key: string): boolean {
  return (
    /_SECRET$/iu.test(key) ||
    /_PRIVATE_KEY$/iu.test(key) ||
    /PASSWORD$/iu.test(key)
  );
}

export function scrubOpenCodeHelperEnv(
  env: NodeJS.ProcessEnv,
  explicitEnv: Partial<Record<string, string | undefined>> = {},
): void {
  const keptKeys = new Set<string>([
    ...DEFAULT_MODEL_PROVIDER_ENV_KEYS,
    ...parseModelProviderEnvKeys(env.R_MODEL_ENV_KEYS),
    ...Object.entries(explicitEnv).flatMap(([key, value]) =>
      value === undefined ? [] : [key],
    ),
  ]);

  for (const key of Object.keys(env)) {
    if (keptKeys.has(key)) {
      continue;
    }

    if (isBlockedHelperEnvKey(key)) {
      delete env[key];
    }
  }
}
