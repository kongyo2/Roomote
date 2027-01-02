import { buildBaseWorkerEnv } from './base';
import { buildWorkerContextEnv } from './context';
import type { BuildWorkerEnvOptions } from './types';

export function buildBlaxelWorkerEnv({
  authToken,
  sandboxExpiresAtMs,
  extraEnv,
  deploymentSlug,
  environmentId,
  image,
}: BuildWorkerEnvOptions & {
  deploymentSlug?: string;
  image: string;
}): Record<string, string> {
  return {
    ...buildBaseWorkerEnv({
      authToken,
      sandboxExpiresAtMs,
      extraEnv,
      environmentId,
    }),
    ...buildWorkerContextEnv({
      provider: 'blaxel',
      fingerprint: image,
      fingerprintKind: 'base-image',
      deploymentSlug,
      environmentId,
    }),
    HOME: '/home/roomote',
    MISE_DATA_DIR: '/opt/mise',
    MISE_CACHE_DIR: '/opt/mise/cache',
  };
}
