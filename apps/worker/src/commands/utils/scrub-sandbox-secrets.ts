import { rmSync } from 'fs';
import { homedir } from 'os';

import { engageCredentialWriteBarrier } from '../../lib/credential-write-barrier';
import {
  ensureSourceControlTokenEnvFiles,
  removeSourceControlCredentialFiles,
} from '../../lib/github-token';
import { resolveOpenCodeCredentialFilePaths } from '../../run-task/agent-home';

import { writeCommonEnvFile } from './env-vars';

interface ScrubLogger {
  info(message: string): void;
  warn(message: string): void;
}

interface OpenCodeRuntime {
  homeDir?: string;
  runtimeEnv?: Record<string, string | undefined>;
}

interface ScrubSandboxSecretsResult {
  failedSteps: string[];
}

function runScrubStep(
  step: string,
  logger: ScrubLogger,
  scrub: () => void,
): boolean {
  try {
    scrub();
    return true;
  } catch (error) {
    logger.warn(
      `[scrubSandboxSecrets] Failed to ${step}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}

export async function scrubSandboxSecretsBeforeSnapshot(
  logger: ScrubLogger = console,
  openCodeRuntime: OpenCodeRuntime = {},
): Promise<ScrubSandboxSecretsResult> {
  logger.info(
    '[scrubSandboxSecrets] Removing credential material before filesystem snapshot',
  );

  await engageCredentialWriteBarrier();

  const failedSteps: string[] = [];
  const trackScrubStep = (step: string, scrub: () => void): void => {
    if (!runScrubStep(step, logger, scrub)) {
      failedSteps.push(step);
    }
  };

  trackScrubStep('rewrite common env file without env vars', () => {
    ensureSourceControlTokenEnvFiles();
    writeCommonEnvFile({});
  });

  trackScrubStep('remove source-control credential files', () =>
    removeSourceControlCredentialFiles(),
  );

  trackScrubStep('remove OpenCode credential files', () => {
    for (const filePath of resolveOpenCodeCredentialFilePaths(
      openCodeRuntime.homeDir ?? homedir(),
      openCodeRuntime.runtimeEnv ?? process.env,
    )) {
      rmSync(filePath, { force: true });
    }
  });

  return { failedSteps };
}
