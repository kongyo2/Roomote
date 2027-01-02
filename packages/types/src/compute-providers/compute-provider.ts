import { SANDBOX_FILES_DIR } from './worker-runtime';

export const computeProviders = [
  'modal',
  'docker',
  'daytona',
  'e2b',
  'blaxel',
  'box',
  'roomote',
  'azure',
] as const;

export type ComputeProvider = (typeof computeProviders)[number];

export const snapshotCapableComputeProviders = [
  'modal',
  'e2b',
  'daytona',
  'roomote',
  'azure',
  'box',
] as const satisfies readonly ComputeProvider[];

export const standbyResumeCapableComputeProviders = [
  'docker',
  'blaxel',
  'box',
  'azure',
] as const satisfies readonly ComputeProvider[];

export const sleepCheckManagedComputeProviders = [
  ...snapshotCapableComputeProviders,
  'docker',
  'blaxel',
  'box',
] as const satisfies readonly ComputeProvider[];

export const isComputeProvider = (
  provider: string,
): provider is ComputeProvider =>
  computeProviders.includes(provider as ComputeProvider);

export const isSleepCheckManagedComputeProvider = (
  provider: string | null | undefined,
): provider is ComputeProvider =>
  sleepCheckManagedComputeProviders.includes(
    provider as (typeof sleepCheckManagedComputeProviders)[number],
  );

export const isSnapshotCapableComputeProvider = (
  provider: string | null | undefined,
): provider is ComputeProvider =>
  snapshotCapableComputeProviders.includes(
    provider as (typeof snapshotCapableComputeProviders)[number],
  );

export const isStandbyResumeCapableComputeProvider = (
  provider: string | null | undefined,
): provider is ComputeProvider =>
  standbyResumeCapableComputeProviders.includes(
    provider as (typeof standbyResumeCapableComputeProviders)[number],
  );

export const isTaskResumeCapableComputeProvider = (
  provider: string | null | undefined,
): provider is ComputeProvider =>
  isSnapshotCapableComputeProvider(provider) ||
  isStandbyResumeCapableComputeProvider(provider);

export type WorkerRuntimeEnvironment = ComputeProvider | 'sandbox' | 'local';

export interface WorkerRuntimePaths {
  runtime: WorkerRuntimeEnvironment;
  sandboxRootDir: string;
  workspaceReposDir: string;
  vscodeUserDataDir: string;
}

type RuntimePathsWithoutEnvironment = Omit<WorkerRuntimePaths, 'runtime'>;
type ExistsSyncFn = (path: string) => boolean;

export const SANDBOX_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    sandboxRootDir: SANDBOX_FILES_DIR,
    workspaceReposDir: `${SANDBOX_FILES_DIR}/repos`,
    vscodeUserDataDir: `${SANDBOX_FILES_DIR}/.vscode`,
  });

export const MODAL_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const DAYTONA_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const E2B_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const BLAXEL_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const BOX_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const AZURE_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

export const LOCAL_WORKER_RUNTIME_PATHS: RuntimePathsWithoutEnvironment =
  Object.freeze({
    ...SANDBOX_WORKER_RUNTIME_PATHS,
  });

const RUNTIME_PATHS_BY_ENVIRONMENT: Record<
  WorkerRuntimeEnvironment,
  RuntimePathsWithoutEnvironment
> = {
  sandbox: SANDBOX_WORKER_RUNTIME_PATHS,
  modal: MODAL_WORKER_RUNTIME_PATHS,
  docker: SANDBOX_WORKER_RUNTIME_PATHS,
  daytona: DAYTONA_WORKER_RUNTIME_PATHS,
  e2b: E2B_WORKER_RUNTIME_PATHS,
  blaxel: BLAXEL_WORKER_RUNTIME_PATHS,
  box: BOX_WORKER_RUNTIME_PATHS,
  roomote: MODAL_WORKER_RUNTIME_PATHS,
  azure: AZURE_WORKER_RUNTIME_PATHS,
  local: LOCAL_WORKER_RUNTIME_PATHS,
};

export function detectWorkerRuntimeEnvironment(
  existsSync: ExistsSyncFn,
): WorkerRuntimeEnvironment {
  return existsSync(SANDBOX_WORKER_RUNTIME_PATHS.sandboxRootDir)
    ? 'sandbox'
    : 'local';
}

export function getWorkerRuntimePaths(
  runtime: WorkerRuntimeEnvironment,
): WorkerRuntimePaths {
  return {
    runtime,
    ...RUNTIME_PATHS_BY_ENVIRONMENT[runtime],
  };
}

export function resolveWorkerRuntimePaths(options?: {
  provider?: ComputeProvider;
  runtime?: WorkerRuntimeEnvironment;
  existsSync?: ExistsSyncFn;
}): WorkerRuntimePaths {
  if (options?.provider) {
    return getWorkerRuntimePaths(options.provider);
  }

  if (options?.runtime) {
    return getWorkerRuntimePaths(options.runtime);
  }

  if (!options?.existsSync) {
    throw new Error(
      'resolveWorkerRuntimePaths requires either provider, runtime, or existsSync',
    );
  }

  const runtime = detectWorkerRuntimeEnvironment(options.existsSync);

  return getWorkerRuntimePaths(runtime);
}

export function resolveComputeProviderTarget(
  provider: string | null | undefined,
  fallback?: ComputeProvider,
): ComputeProvider;
export function resolveComputeProviderTarget(
  provider: string | null | undefined,
  fallback: () => Promise<ComputeProvider>,
): Promise<ComputeProvider>;
export function resolveComputeProviderTarget(
  provider: string | null | undefined,
  fallback: ComputeProvider | (() => Promise<ComputeProvider>) = 'docker',
): ComputeProvider | Promise<ComputeProvider> {
  if (provider && isComputeProvider(provider)) {
    return typeof fallback === 'function'
      ? Promise.resolve(provider)
      : provider;
  }

  return typeof fallback === 'function' ? fallback() : fallback;
}
