import { getSourceControlTokenEnvVars } from '@roomote/types';

export function buildHarnessCommandEnv(
  runtimeEnv: Record<string, string>,
): Record<string, string> {
  const commandEnv = { ...runtimeEnv };

  for (const envVar of getSourceControlTokenEnvVars()) {
    delete commandEnv[envVar];
  }

  return commandEnv;
}
