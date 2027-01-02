import { resolveEffectiveDeploymentEnvVars } from './model-runtime-config';

const CACHE_TTL_MS = 30_000;

let cachedSigningSecret: {
  value: string | null;
  expiresAtMs: number;
} | null = null;

export async function resolveSlackSigningSecret(): Promise<string | null> {
  const fromEnv = process.env.R_SLACK_SIGNING_SECRET?.trim();

  if (fromEnv) {
    return fromEnv;
  }

  const nowMs = Date.now();

  if (cachedSigningSecret && cachedSigningSecret.expiresAtMs > nowMs) {
    return cachedSigningSecret.value;
  }

  const deploymentEnvVars = await resolveEffectiveDeploymentEnvVars();
  const value = deploymentEnvVars.R_SLACK_SIGNING_SECRET?.trim() || null;

  cachedSigningSecret = { value, expiresAtMs: nowMs + CACHE_TTL_MS };

  return value;
}

export function invalidateSlackSigningSecretCache(): void {
  cachedSigningSecret = null;
}
