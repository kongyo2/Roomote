import * as fs from 'node:fs';

import {
  type ComputeProvider,
  isComputeProvider,
  resolveWorkerRuntimePaths,
} from '@roomote/types';

import { substituteEnvVars } from '../../../env';
import type { StartupLogger } from '../../../logging';
import { WorkspaceManager, type WorkspaceConfig } from '../../../workspace';
import { preserveToolConfigGuard } from '../../../workspace/tool-config-policy';

import { timedStep } from '../logging';

export function resolveComputeProviderFromEnv(): ComputeProvider | undefined {
  const providerFromEnv =
    process.env.COMPUTE_PROVIDER ?? process.env.WORKER_TARGET;

  return providerFromEnv && isComputeProvider(providerFromEnv)
    ? providerFromEnv
    : undefined;
}

export function resolveRuntimePathsForWorker() {
  const provider = resolveComputeProviderFromEnv();

  if (provider) {
    return resolveWorkerRuntimePaths({ provider });
  }

  return resolveWorkerRuntimePaths({ existsSync: fs.existsSync });
}

export function createWorkspaceManager(
  envVars: Record<string, string | undefined>,
  logger?: StartupLogger,
): {
  workspaceRoot: string;
  workspaceManager: WorkspaceManager;
} {
  const workspaceRoot = resolveRuntimePathsForWorker().workspaceReposDir;
  const workspaceManager = new WorkspaceManager(
    workspaceRoot,
    envVars,
    false,
    logger
      ? (label, fn) => timedStep(logger, `initializeRepositories: ${label}`, fn)
      : undefined,
  );

  return { workspaceRoot, workspaceManager };
}

export function applyEnvironmentEnvVars(
  workspace: WorkspaceConfig,
  envVars: Record<string, string | undefined>,
): void {
  if (workspace.type === 'environment' && workspace.environmentConfig.env) {
    const guardedPaths = envVars.MISE_IGNORED_CONFIG_PATHS;
    Object.assign(
      envVars,
      substituteEnvVars(
        workspace.environmentConfig.env,
        getDefinedEnvVars(envVars),
      ),
    );
    preserveToolConfigGuard(envVars, guardedPaths);
  }

  if (
    workspace.type === 'environment' &&
    workspace.environmentConfig.oidc?.aws
  ) {
    envVars.AWS_WEB_IDENTITY_TOKEN_FILE =
      workspace.environmentConfig.oidc.aws.token_file;
    envVars.AWS_ROLE_ARN = workspace.environmentConfig.oidc.aws.role_arn;

    if (workspace.environmentConfig.oidc.aws.region) {
      envVars.AWS_REGION = workspace.environmentConfig.oidc.aws.region;
      envVars.AWS_DEFAULT_REGION = workspace.environmentConfig.oidc.aws.region;
    }
  }
}

function getDefinedEnvVars(
  envVars: Record<string, string | undefined>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(envVars).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}
