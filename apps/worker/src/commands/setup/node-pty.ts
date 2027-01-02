import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execa } from 'execa';
import {
  type WorkerRuntimePaths,
  resolveWorkerRuntimePaths,
} from '@roomote/types';

import type { StartupLogger } from '../../logging';

import { formatDurationMs } from './logging';
import { resolveNpmInstallCommand } from './npm-install-command';
import {
  NODE_PTY_PACKAGE_SPEC,
  getSharedSandboxRuntimePackageSpecs,
  usesSharedSandboxRuntimePackages,
} from './shared-runtime-packages';

export async function installNodePty(logger: StartupLogger): Promise<void> {
  try {
    createRequire(import.meta.url)('node-pty');
    return;
  } catch {
    // Not found, proceed with install.
  }

  const runtimePaths = resolveWorkerRuntimePaths({ existsSync: fs.existsSync });

  const installRoot = resolveNodePtyInstallRoot({
    moduleUrl: import.meta.url,
    runtimePaths,
  });
  const packageSpecs = getNodePtyInstallPackageSpecs(runtimePaths);

  fs.mkdirSync(installRoot, { recursive: true });

  try {
    const installStartedAt = Date.now();
    const npmInstallCommand = await resolveNpmInstallCommand();

    logger.debug.log(
      usesSharedSandboxRuntimePackages(runtimePaths)
        ? 'Installing shared runtime packages to repair node-pty'
        : 'Installing node-pty',
    );

    await execa(
      npmInstallCommand.command,
      [
        ...npmInstallCommand.argsPrefix,
        'install',
        '--prefix',
        installRoot,
        '--no-save',
        '--no-package-lock',
        ...packageSpecs,
      ],
      {
        stdin: 'ignore',
      },
    );

    logger.debug.log(
      `node-pty install completed in ${formatDurationMs(Date.now() - installStartedAt)} (installRoot=${installRoot})`,
    );
  } catch (error) {
    logger.userLog.error(
      `Failed to install node-pty: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function getNodePtyInstallPackageSpecs(
  runtimePaths: WorkerRuntimePaths,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (usesSharedSandboxRuntimePackages(runtimePaths)) {
    return getSharedSandboxRuntimePackageSpecs(env);
  }

  return [NODE_PTY_PACKAGE_SPEC];
}

export function resolveNodePtyInstallRoot({
  moduleUrl,
  runtimePaths,
}: {
  moduleUrl: string;
  runtimePaths: WorkerRuntimePaths;
}): string {
  if (runtimePaths.runtime !== 'local') {
    return runtimePaths.sandboxRootDir;
  }

  const moduleDir = path.dirname(fileURLToPath(moduleUrl));

  return path.resolve(moduleDir, '..', '..', '..');
}
