import {
  TaskPayloadKind,
  NonRetryableSpawnError,
  resolveConfiguredComputeProviderResources,
  getPrimaryPortFromConfig,
  getComputeProviderCommandOutputSource,
} from '@roomote/types';
import {
  type TaskRun,
  createComputeProviderMutationEventRecorder,
  db,
  taskRuns,
  eq,
  sql,
} from '@roomote/db/server';
import { stampTaskRunMilestone } from '@roomote/sdk/server';
import {
  type ComputeProviderClient,
  createCommandOutputTranscriptRecorder,
  buildComputeProviderMutationDetails,
  buildModalWorkerEnv,
  cleanupModalInstance,
  createComputeProviderClient,
  createModalMachine,
  parseModalRegions,
  RoomoteBrokerClient,
  resolveAuthBypassHeaderName,
  resolveAuthBypassValue,
} from '@roomote/compute-providers';

import { primeEnvironmentOidcForMachine } from '../sandbox-oidc';
import {
  prepareHostedWorkerLaunch,
  type CredentialEgressLifecycle,
} from '../credential-egress';
import {
  getNamedPortsForTaskRun,
  shouldEnableAuthBypassForTaskRun,
  updateTaskRunMachine,
} from '../utils';
import { resolveTaskSandboxMemoryMiB } from './task-sandbox-resources';
import {
  COMPUTE_BOOTSTRAP_TIMEOUT_MS,
  COMPUTE_CREATE_INSTANCE_TIMEOUT_MS,
} from './timeouts';

const MODAL_LAUNCH_OUTPUT_TEXT_LIMIT = 500;
const LAUNCH_DIAGNOSTIC_PROBE_TIMEOUT_MS = 15_000;

type WorkerExitResult = {
  disposition: 'ignore' | 'restart' | 'failed';
  classification: 'routine' | 'active_failure' | 'bootstrap_failure';
  shutdownReason: string | null;
};

function formatWorkerExitLog(exitCode: number, result: WorkerExitResult) {
  const reason =
    result.shutdownReason === 'state_unavailable'
      ? 'lifecycle state unavailable'
      : result.classification === 'routine'
        ? result.shutdownReason
          ? `routine shutdown: ${result.shutdownReason}`
          : 'routine exit'
        : result.classification === 'active_failure'
          ? 'active run had no shutdown marker'
          : result.shutdownReason === 'bootstrap_restart_pending'
            ? 'bootstrap restart scheduled'
            : 'bootstrap failure recorded';

  return `worker exited with code ${exitCode}; ${reason}`;
}

function createCentralCommandOutputRecorder(runId: number) {
  return createCommandOutputTranscriptRecorder({
    write: async (entries, maxChars) => {
      await db
        .update(taskRuns)
        .set({
          log: sql<string>`right(coalesce(${taskRuns.log}, '') || ${entries}, ${maxChars})`,
        })
        .where(eq(taskRuns.id, runId));
    },
    onWriteError: (error) => {
      console.warn(
        `[spawnModalWorker] Failed to retain compute output for task run #${runId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
}

class DetachedWorkerLaunchError extends Error {
  public readonly details: Record<string, unknown>;

  public constructor(message: string, details: Record<string, unknown>) {
    super(message);
    this.name = 'DetachedWorkerLaunchError';
    this.details = details;
  }
}

function truncateLaunchOutput(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  return trimmed.length > MODAL_LAUNCH_OUTPUT_TEXT_LIMIT
    ? `${trimmed.slice(0, MODAL_LAUNCH_OUTPUT_TEXT_LIMIT)}...`
    : trimmed;
}

function buildLaunchOutputSummary(
  result: { stdout?: string; stderr?: string },
  probeDiagnostics?: string,
): string | undefined {
  const stdout = truncateLaunchOutput(result.stdout);
  const stderr = truncateLaunchOutput(result.stderr);
  const parts = [
    ...(stderr ? [`stderr: ${stderr}`] : []),
    ...(stdout ? [`stdout: ${stdout}`] : []),
    ...(probeDiagnostics ? [probeDiagnostics] : []),
  ];

  return parts.length > 0 ? parts.join('; ') : undefined;
}

function buildDetachedWorkerExitError(
  command: string,
  result: {
    exitCode: number | null;
    commandId?: string;
    stdout?: string;
    stderr?: string;
  },
  probeDiagnostics?: string,
): DetachedWorkerLaunchError {
  const stdout = truncateLaunchOutput(result.stdout);
  const stderr = truncateLaunchOutput(result.stderr);
  const summary = buildLaunchOutputSummary(result, probeDiagnostics);
  const message = `Detached "worker ${command}" exited immediately with code ${result.exitCode}${
    summary ? `; ${summary}` : ''
  }`;

  return new DetachedWorkerLaunchError(message, {
    commandId: result.commandId ?? null,
    exitCode: result.exitCode,
    ...(stdout ? { stdout } : {}),
    ...(stderr ? { stderr } : {}),
    ...(probeDiagnostics ? { launchDiagnostics: probeDiagnostics } : {}),
  });
}

async function captureWorkerLaunchDiagnostics(
  computeClient: ComputeProviderClient,
  instanceId: string,
): Promise<string> {
  try {
    const probe = await computeClient.runCommand({
      instanceId,
      cmd: 'worker',
      args: ['--version'],
      signal: AbortSignal.timeout(LAUNCH_DIAGNOSTIC_PROBE_TIMEOUT_MS),
    });
    const probeStderr = truncateLaunchOutput(probe.stderr);
    const probeStdout = truncateLaunchOutput(probe.stdout);

    return [
      `probe "worker --version" exited with code ${probe.exitCode}`,
      ...(probeStderr ? [`probe stderr: ${probeStderr}`] : []),
      ...(probeStdout ? [`probe stdout: ${probeStdout}`] : []),
    ].join('; ');
  } catch (error) {
    return `probe "worker --version" failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
}

function getWorkerLaunchCommand(
  taskRun: TaskRun,
): 'snapshot' | 'resume' | 'run' {
  return taskRun.payloadKind === TaskPayloadKind.SnapshotEnvironment
    ? 'snapshot'
    : taskRun.payloadKind === TaskPayloadKind.SnapshotResume
      ? 'resume'
      : 'run';
}

function getWorkerLaunchArgs(taskRun: TaskRun, machineId: string): string[] {
  const command = getWorkerLaunchCommand(taskRun);

  return taskRun.payloadKind === TaskPayloadKind.SnapshotEnvironment
    ? [
        'snapshot',
        '--task-run-id',
        taskRun.id.toString(),
        '--environment-id',
        taskRun.payload.environmentId ?? '',
        '--sandbox-id',
        machineId,
      ]
    : [command, taskRun.id.toString()];
}

export async function spawnModalWorker(
  taskRun: TaskRun,
  authToken: string,
  config: {
    vendor?: 'modal' | 'roomote';
    backend?: 'modal' | 'broker';
    brokerUrl?: string;
    modalTokenId: string;
    modalTokenSecret: string;
    modalEndpoint?: string;
    modalEnvironment?: string;
    modalAppName?: string;
    modalBaseImageRef: string;
    modalRegistryUsername?: string;
    modalRegistryPassword?: string;
    modalEcrOidcRoleArn?: string;
    modalEcrRegion?: string;
    modalRegions?: string;
    modalVmMemoryMiB: number;
    modalTimeoutMs: number;
    localTarballPath?: string;
    deploymentSlug?: string;
    modalTags?: Record<string, string>;
    onWorkerExit?: (event: {
      exitCode: number;
      launchDiagnostics?: string;
    }) => Promise<WorkerExitResult>;
    onWorkerRestart?: () => void;
    credentialEgress?: CredentialEgressLifecycle;
  },
): Promise<{
  machineId: string;
  sandboxCmdId?: string;
}> {
  const {
    vendor = 'modal',
    backend = 'modal',
    brokerUrl,
    modalTokenId,
    modalTokenSecret,
    modalEndpoint,
    modalEnvironment,
    modalAppName,
    modalBaseImageRef,
    modalRegistryUsername,
    modalRegistryPassword,
    modalEcrOidcRoleArn,
    modalEcrRegion,
    modalRegions,
    modalVmMemoryMiB,
    modalTimeoutMs,
    localTarballPath,
    deploymentSlug,
    modalTags,
    onWorkerExit,
    onWorkerRestart,
    credentialEgress,
  } = config;
  const parsedModalRegions = parseModalRegions(modalRegions);
  const launchHostedWorker = await prepareHostedWorkerLaunch({
    credentialEgress,
    taskRun,
    provider: vendor,
  });
  const environmentId = taskRun.payload.environmentId;

  const { namedPorts, environmentSnapshotId, environmentConfig } =
    await getNamedPortsForTaskRun(taskRun);

  const sandboxResources = await resolveTaskSandboxMemoryMiB(
    taskRun,
    environmentConfig,
  );
  const useVmRuntime = sandboxResources.needsNestedDocker;

  const shouldEnableAuthBypass = shouldEnableAuthBypassForTaskRun({
    environmentConfig,
    namedPorts,
  });

  const authBypassValue = shouldEnableAuthBypass
    ? resolveAuthBypassValue(environmentConfig)
    : undefined;

  const authBypassHeaderName = shouldEnableAuthBypass
    ? resolveAuthBypassHeaderName(environmentConfig)
    : undefined;

  let launchOptions:
    | { launchMode: 'fresh' }
    | { launchMode: 'environment_snapshot'; sourceSnapshotId: string }
    | { launchMode: 'task_snapshot'; sourceSnapshotId: string };

  if (taskRun.payloadKind === TaskPayloadKind.SnapshotResume) {
    const snapshotId = taskRun.sourceSnapshotId;

    if (!snapshotId) {
      throw new NonRetryableSpawnError(
        `SnapshotResume task run #${taskRun.id} missing sourceSnapshotId`,
      );
    }

    launchOptions = {
      launchMode: 'task_snapshot',
      sourceSnapshotId: snapshotId,
    };
  } else if (taskRun.payloadKind === TaskPayloadKind.SnapshotEnvironment) {
    launchOptions = { launchMode: 'fresh' };
  } else {
    const snapshotId =
      taskRun.sourceSnapshotId ?? environmentSnapshotId ?? undefined;

    launchOptions = snapshotId
      ? { launchMode: 'environment_snapshot', sourceSnapshotId: snapshotId }
      : { launchMode: 'fresh' };
  }

  if (
    taskRun.payloadKind === TaskPayloadKind.SnapshotEnvironment &&
    !taskRun.payload.environmentId
  ) {
    throw new Error(
      `SnapshotEnvironment task run #${taskRun.id} missing environmentId in payload`,
    );
  }

  console.log(
    `[spawnModalWorker] Creating modal instance for task run #${taskRun.id}... ${JSON.stringify(
      {
        ...launchOptions,
        namedPorts: namedPorts.map((p) => p.name),
      },
    )}`,
  );

  const createMachineStart = Date.now();

  const mutationContext = {
    launchMode: launchOptions.launchMode,
    sourceSnapshotId:
      'sourceSnapshotId' in launchOptions
        ? launchOptions.sourceSnapshotId
        : null,
    ports: namedPorts.map(({ port }) => port),
  } as const;

  const recordMutation = createComputeProviderMutationEventRecorder(
    db,
    {
      runId: taskRun.id,
      taskId: taskRun.taskId,
    },
    { logPrefix: 'spawnModalWorker', logger: console },
  );
  const computeLog =
    getComputeProviderCommandOutputSource(vendor) === 'central'
      ? createCentralCommandOutputRecorder(taskRun.id)
      : undefined;
  const classifyWorkerExit = onWorkerExit
    ? async (event: {
        exitCode: number;
        launchDiagnostics?: string;
      }): Promise<WorkerExitResult> => {
        try {
          const result = await onWorkerExit(event);
          await computeLog?.append(
            'command',
            formatWorkerExitLog(event.exitCode, result),
          );
          return result;
        } catch (error) {
          await computeLog?.append(
            'command',
            `worker exited with code ${event.exitCode}; lifecycle classification failed`,
          );
          throw error;
        }
      }
    : undefined;

  const configuredResources = resolveConfiguredComputeProviderResources({
    provider: 'modal',
    configuredCpuCores: 2,
    configuredMemoryMiB: useVmRuntime
      ? modalVmMemoryMiB
      : sandboxResources.memoryMiB,
  });
  const modalConfig = {
    vendor,
    tokenId: modalTokenId,
    tokenSecret: modalTokenSecret,
    baseImageRef: modalBaseImageRef,
    ...(modalEndpoint ? { endpoint: modalEndpoint } : {}),
    ...(modalEnvironment ? { environment: modalEnvironment } : {}),
    ...(modalAppName ? { appName: modalAppName } : {}),
    ...(modalRegistryUsername
      ? { registryUsername: modalRegistryUsername }
      : {}),
    ...(modalRegistryPassword
      ? { registryPassword: modalRegistryPassword }
      : {}),
    ...(modalEcrOidcRoleArn ? { ecrOidcRoleArn: modalEcrOidcRoleArn } : {}),
    ...(modalEcrRegion ? { ecrRegion: modalEcrRegion } : {}),
    ...(parsedModalRegions ? { regions: parsedModalRegions } : {}),
    ...(useVmRuntime ? { vmRuntime: true } : {}),
    ...(configuredResources.configuredCpuCores !== null
      ? { cpu: configuredResources.configuredCpuCores }
      : {}),
    ...(configuredResources.configuredMemoryMiB !== null
      ? { memoryMiB: configuredResources.configuredMemoryMiB }
      : {}),
    timeoutMs: modalTimeoutMs,
  };

  const computeClient =
    backend === 'broker'
      ? new RoomoteBrokerClient({
          brokerUrl: brokerUrl ?? '',
          tenantId: modalTokenId,
          brokerKey: modalTokenSecret,
          baseImageRef: modalBaseImageRef,
          ...(parsedModalRegions ? { regions: parsedModalRegions } : {}),
          ...(useVmRuntime ? { vmRuntime: true } : {}),
          ...(configuredResources.configuredCpuCores !== null
            ? { cpu: configuredResources.configuredCpuCores }
            : {}),
          ...(configuredResources.configuredMemoryMiB !== null
            ? { memoryMiB: configuredResources.configuredMemoryMiB }
            : {}),
          timeoutMs: modalTimeoutMs,
        })
      : createComputeProviderClient({
          provider: 'modal',
          config: modalConfig,
        });

  await stampTaskRunMilestone({
    runId: taskRun.id,
    field: 'provisionStartedAt',
    launchMode: launchOptions.launchMode,
  }).catch((error) => {
    console.warn(
      `[spawnModalWorker] Failed to stamp provisionStartedAt for task run #${taskRun.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  await computeLog?.append('command', 'sandbox provisioning started');
  let machine: Awaited<ReturnType<typeof createModalMachine>>;
  try {
    machine = await createModalMachine({
      modalTokenId,
      modalTokenSecret,
      modalEndpoint,
      modalEnvironment,
      modalAppName,
      modalBaseImageRef,
      modalRegistryUsername,
      modalRegistryPassword,
      modalEcrOidcRoleArn,
      modalEcrRegion,
      namedPorts,
      tags: modalTags,
      timeoutMs: modalTimeoutMs,
      localTarballPath,
      createInstanceTimeoutMs: COMPUTE_CREATE_INSTANCE_TIMEOUT_MS,
      bootstrapTimeoutMs: COMPUTE_BOOTSTRAP_TIMEOUT_MS,
      computeClient,
      onMutation: recordMutation,
      ...launchOptions,
    });
  } catch (error) {
    await computeLog?.append(
      'command',
      `sandbox provisioning failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw error;
  }

  const command = getWorkerLaunchCommand(taskRun);
  const args = getWorkerLaunchArgs(taskRun, machine.machineId);

  let immediateExitDisposition: 'restart' | 'failed' | undefined;
  let workerExitClassification: Promise<WorkerExitResult> | undefined;

  try {
    await updateTaskRunMachine({
      taskRun,
      vendor,
      machineId: machine.machineId,
      namedPorts,
      domainFn: (port) => machine.domain(port),
      proxyPorts: machine.proxyPorts ?? {},
      explicitPrimaryPortName: getPrimaryPortFromConfig(
        environmentConfig?.ports,
      )?.name,
      sourceSnapshotId:
        'sourceSnapshotId' in launchOptions
          ? launchOptions.sourceSnapshotId
          : null,
      authBypassValue,
      authBypassHeaderName,
      ...configuredResources,
    });

    await stampTaskRunMilestone({
      runId: taskRun.id,
      field: 'provisionReadyAt',
    }).catch((error) => {
      console.warn(
        `[spawnModalWorker] Failed to stamp provisionReadyAt for task run #${taskRun.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    if (environmentId && environmentConfig) {
      await primeEnvironmentOidcForMachine({
        taskId: taskRun.taskId,
        environmentId,
        environmentConfig,
        computeProvider: vendor,
        computeProviderId: machine.machineId,
        runId: taskRun.id,
        context: 'Fresh Modal launch',
      });
    }

    console.log(
      `[spawnModalWorker] Modal instance created for task run #${taskRun.id} in ${Date.now() - createMachineStart}ms ${JSON.stringify(
        { machineId: machine.machineId },
      )}`,
    );
    await recordMutation({
      provider: vendor,
      operation: 'run_command',
      eventType: 'started',
      instanceId: machine.machineId,
      message: `Calling runCommand to launch detached worker ${command} for Modal instance ${machine.machineId}.`,
      details: buildComputeProviderMutationDetails(mutationContext, {
        command: 'worker',
        args,
        detached: true,
        phase: 'launch_worker',
      }),
    });
    await computeLog?.append(
      'command',
      `worker ${args.join(' ')} started on ${machine.machineId}`,
    );

    const admissionAbortController = new AbortController();
    const result = await launchHostedWorker(
      buildModalWorkerEnv({
        authToken,
        sandboxExpiresAtMs: Date.now() + modalTimeoutMs,
        deploymentSlug,
        environmentId,
        baseImageRef: modalBaseImageRef,
        extraEnv: {
          SANDBOX_TIMEOUT_MS: String(modalTimeoutMs),
        },
      }),
      async (env) => {
        const launchResult = await computeClient.runCommand({
          instanceId: machine.machineId,
          cmd: 'worker',
          args,
          env,
          detached: true,
          signal: AbortSignal.timeout(60_000),
          ...(computeLog
            ? {
                onOutput: (event: {
                  stream: 'stdout' | 'stderr';
                  data: string;
                }) => {
                  void computeLog.append(event.stream, event.data);
                },
              }
            : {}),
          ...(onWorkerExit || computeLog
            ? {
                onExit: async ({ exitCode }: { exitCode: number }) => {
                  if (classifyWorkerExit) {
                    workerExitClassification = (async () => {
                      const result = await classifyWorkerExit({ exitCode });
                      const { disposition } = result;

                      if (disposition === 'ignore') {
                        return result;
                      }

                      try {
                        await cleanupModalInstance({
                          computeClient,
                          instanceId: machine.machineId,
                          phase: 'worker_bootstrap_exit',
                          error: new Error(
                            `Detached worker exited before task run #${taskRun.id} started (exit code ${exitCode})`,
                          ),
                          logPrefix: 'spawnModalWorker',
                          onMutation: recordMutation,
                          ...mutationContext,
                        });
                      } catch (error) {
                        if (disposition !== 'restart') {
                          throw error;
                        }

                        console.error(
                          `[spawnModalWorker] Cleanup failed after scheduling worker bootstrap restart for task run #${taskRun.id}`,
                          error,
                        );
                      } finally {
                        if (disposition === 'restart') {
                          onWorkerRestart?.();
                        }
                      }

                      return result;
                    })();
                  }

                  admissionAbortController.abort();

                  if (!classifyWorkerExit) {
                    return;
                  }

                  await workerExitClassification;
                },
              }
            : {}),
        });
        await computeLog?.flush();

        if (launchResult.exitCode !== null) {
          const probeDiagnostics =
            truncateLaunchOutput(launchResult.stdout) ||
            truncateLaunchOutput(launchResult.stderr)
              ? undefined
              : await captureWorkerLaunchDiagnostics(
                  computeClient,
                  machine.machineId,
                );
          const launchDiagnostics = buildLaunchOutputSummary(
            launchResult,
            probeDiagnostics,
          );
          const exitError = buildDetachedWorkerExitError(
            command,
            launchResult,
            probeDiagnostics,
          );

          if (classifyWorkerExit) {
            const result = await classifyWorkerExit({
              exitCode: launchResult.exitCode,
              ...(launchDiagnostics ? { launchDiagnostics } : {}),
            });
            const { disposition } = result;

            if (disposition !== 'ignore') {
              immediateExitDisposition = disposition;
              throw exitError;
            }
          } else {
            await computeLog?.append(
              'command',
              `worker exited with code ${launchResult.exitCode}`,
            );
            throw exitError;
          }
        }

        await recordMutation({
          provider: vendor,
          operation: 'run_command',
          eventType: 'completed',
          instanceId: machine.machineId,
          message: `runCommand launched detached worker ${command} for Modal instance ${machine.machineId}.`,
          details: buildComputeProviderMutationDetails(mutationContext, {
            command: 'worker',
            args,
            detached: true,
            phase: 'launch_worker',
            commandId: launchResult.commandId ?? null,
            commandOutputLookupSupported:
              computeClient.capabilities.supportsCommandOutputLookup,
            exitCode: launchResult.exitCode,
          }),
        });
        await computeLog?.append(
          'command',
          launchResult.commandId
            ? `worker is running as command ${launchResult.commandId}`
            : 'worker is running',
        );

        return launchResult;
      },
      admissionAbortController.signal,
    );

    return {
      machineId: machine.machineId,
      ...(result.commandId ? { sandboxCmdId: result.commandId } : {}),
    };
  } catch (error) {
    if (workerExitClassification) {
      await workerExitClassification;
      return {
        machineId: machine.machineId,
      };
    }

    await computeLog?.append(
      'command',
      `worker launch failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    await recordMutation({
      provider: vendor,
      operation: 'run_command',
      eventType: 'failed',
      instanceId: machine.machineId,
      message: `runCommand failed while launching detached worker for Modal instance ${machine.machineId}.`,
      details: buildComputeProviderMutationDetails(mutationContext, {
        command: 'worker',
        args,
        detached: true,
        phase: 'launch_worker',
        ...(error instanceof DetachedWorkerLaunchError ? error.details : {}),
        error: error instanceof Error ? error.message : String(error),
      }),
    });

    if (immediateExitDisposition) {
      try {
        await cleanupModalInstance({
          computeClient,
          instanceId: machine.machineId,
          phase: 'spawn_worker',
          error,
          logPrefix: 'spawnModalWorker',
          onMutation: recordMutation,
          ...mutationContext,
        });
      } catch (cleanupError) {
        console.error(
          `[spawnModalWorker] Cleanup failed after classified bootstrap exit for task run #${taskRun.id}`,
          cleanupError,
        );
      } finally {
        if (immediateExitDisposition === 'restart') {
          onWorkerRestart?.();
        }
      }

      return { machineId: machine.machineId };
    }

    await cleanupModalInstance({
      computeClient,
      instanceId: machine.machineId,
      phase: 'spawn_worker',
      error,
      logPrefix: 'spawnModalWorker',
      onMutation: recordMutation,
      ...mutationContext,
    });
    throw error;
  }
}
