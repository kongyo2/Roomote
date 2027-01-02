import { Env } from '@roomote/env';
import {
  type ComputeProvider,
  type ComputeProviderConfiguredResources,
  type EnvironmentConfig,
  type NamedPort,
  resolveComputeProviderTarget,
  isSnapshotResumable,
} from '@roomote/types';
import {
  type TaskRun,
  type DatabaseOrTransaction,
  db,
  taskRuns,
  environments,
  eq,
  getEnvironmentSnapshot,
  resolveEffectivePreviewRuntimeConfig,
} from '@roomote/db/server';
import {
  buildMachineRoutingInfo,
  getNamedPortsForEnvironment,
  isEnvironmentSnapshotFromRelease,
} from '@roomote/compute-providers';

interface NamedPortsResult {
  namedPorts: NamedPort[];
  environmentSnapshotId?: string;
  environmentConfig?: EnvironmentConfig;
}

type ShouldEnableAuthBypassForTaskRunParams = {
  environmentConfig?: EnvironmentConfig;
  namedPorts: NamedPort[];
};

function normalizePortName(name: string): string {
  return name.toUpperCase();
}

function requiresPreviewAuth(
  port: Pick<NamedPort, 'unauthenticated'>,
): boolean {
  return port.unauthenticated !== true;
}

async function isPreviewRuntimeReady(): Promise<boolean> {
  const previewRuntimeConfig = await resolveEffectivePreviewRuntimeConfig({
    runtimeEnv: process.env,
    defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
    defaultPreviewDomains: Env.PREVIEW_DOMAINS,
  });

  return previewRuntimeConfig.analysis.isReady;
}

export function shouldEnableAuthBypassForTaskRun({
  environmentConfig,
  namedPorts,
}: ShouldEnableAuthBypassForTaskRunParams): boolean {
  if (!environmentConfig || environmentConfig.auth_bypass_header === false) {
    return false;
  }

  const exposedPortsByName = new Map(
    namedPorts.map((port) => [normalizePortName(port.name), port] as const),
  );

  for (const configuredPort of environmentConfig.ports ?? []) {
    if (!exposedPortsByName.has(normalizePortName(configuredPort.name))) {
      continue;
    }

    if (requiresPreviewAuth(configuredPort)) {
      return true;
    }
  }

  return false;
}

export async function getNamedPortsForTaskRun(
  taskRun: TaskRun,
): Promise<NamedPortsResult> {
  let namedPorts = getNamedPortsForEnvironment({});
  let environmentSnapshotId: string | undefined;
  let environmentConfig: EnvironmentConfig | undefined;

  if (taskRun.payload.environmentId) {
    const environment = await db.query.environments.findFirst({
      where: eq(environments.id, taskRun.payload.environmentId),
    });

    if (environment) {
      environmentConfig = environment.config;
      const previewRuntimeReady = await isPreviewRuntimeReady();

      namedPorts = getNamedPortsForEnvironment({
        ports: previewRuntimeReady ? environmentConfig.ports : undefined,
      });

      const provider = resolveComputeProviderTarget(taskRun.vendor);
      const snapshot = await getEnvironmentSnapshot({
        environmentId: environment.id,
        provider,
      });

      if (
        snapshot?.snapshotId &&
        snapshot.snapshotStatus === 'ready' &&
        isSnapshotResumable(snapshot.snapshotCreatedAt, provider)
      ) {
        if (
          isEnvironmentSnapshotFromRelease(
            snapshot.workerVersion,
            Env.RELEASE_PRODUCT_VERSION,
          )
        ) {
          environmentSnapshotId = snapshot.snapshotId;
        } else {
          console.log(
            `[getNamedPortsForTaskRun] Skipping environment snapshot from another release ${JSON.stringify(
              {
                runId: taskRun.id,
                environmentId: environment.id,
                snapshotId: snapshot.snapshotId,
                snapshotWorkerVersion: snapshot.workerVersion,
                applicationProductVersion: Env.RELEASE_PRODUCT_VERSION,
              },
            )}`,
          );
        }
      }

      return {
        namedPorts,
        environmentSnapshotId,
        environmentConfig,
      };
    }
  }

  return { namedPorts, environmentSnapshotId, environmentConfig };
}

type UpdateTaskRunMachineInfoParams = {
  taskRun: TaskRun;
  vendor?: ComputeProvider;
  machineId: string;
  proxyPorts?: Record<string, number>;
  sourceSnapshotId?: string | null;
  explicitPrimaryPortName?: string;
  sandboxServerUrl?: string;
  authBypassValue?: string;
  authBypassHeaderName?: string;
} & Partial<ComputeProviderConfiguredResources> &
  (
    | {
        machineDomains: Record<string, string>;
        namedPorts?: never;
        domainFn?: never;
      }
    | {
        namedPorts: NamedPort[];
        domainFn: (port: number) => string;
        machineDomains?: never;
      }
  );

type UpdateTaskRunMachineOptions = {
  db?: DatabaseOrTransaction;
};

export async function updateTaskRunMachine(
  params: UpdateTaskRunMachineInfoParams,
  options: UpdateTaskRunMachineOptions = {},
): Promise<void> {
  const {
    taskRun,
    vendor,
    machineId,
    proxyPorts,
    sourceSnapshotId,
    explicitPrimaryPortName,
    sandboxServerUrl,
    authBypassValue,
    authBypassHeaderName,
    configuredVcpus,
    configuredCpuCores,
    configuredMemoryMiB,
  } = params;

  const routingInfo =
    'namedPorts' in params && params.namedPorts
      ? buildMachineRoutingInfo({
          namedPorts: params.namedPorts,
          domainFn: params.domainFn,
          proxyPorts,
          explicitPrimaryPortName,
        })
      : buildMachineRoutingInfo({
          machineDomains: params.machineDomains,
          proxyPorts,
          explicitPrimaryPortName,
        });

  const database = options.db ?? db;

  await database
    .update(taskRuns)
    .set({
      ...(vendor ? { vendor } : {}),
      machineId,
      machineDomain: routingInfo.machineDomain,
      machineDomains: routingInfo.machineDomains,
      primaryPortName: routingInfo.primaryPortName,
      sandboxServerUrl: sandboxServerUrl ?? routingInfo.sandboxServerUrl,
      proxyPorts:
        proxyPorts && Object.keys(proxyPorts).length > 0
          ? proxyPorts
          : undefined,
      ...(sourceSnapshotId === null
        ? { sourceSnapshotId: null }
        :
          sourceSnapshotId && !taskRun.sourceSnapshotId
          ? { sourceSnapshotId }
          : {}),
      ...(authBypassValue ? { authBypassValue } : {}),
      ...(authBypassHeaderName ? { authBypassHeaderName } : {}),
      ...(configuredVcpus !== undefined ? { configuredVcpus } : {}),
      ...(configuredCpuCores !== undefined ? { configuredCpuCores } : {}),
      ...(configuredMemoryMiB !== undefined ? { configuredMemoryMiB } : {}),
    })
    .where(eq(taskRuns.id, taskRun.id));
}

export async function clearTaskRunMachine(
  taskRunId: number,
  options: UpdateTaskRunMachineOptions = {},
): Promise<void> {
  const database = options.db ?? db;

  await database
    .update(taskRuns)
    .set({
      machineId: null,
      machineDomain: null,
      machineDomains: null,
      primaryPortName: null,
      sandboxServerUrl: null,
      sandboxCmdId: null,
      proxyPorts: null,
    })
    .where(eq(taskRuns.id, taskRunId));
}
