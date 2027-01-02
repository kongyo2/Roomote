import {
  type ComputeProviderLaunchMode,
  type NamedPort,
  SANDBOX_FILES_DIR,
} from '@roomote/types';

import { createComputeProviderClient } from '../factory';
import { generateProxyPorts, getExposedPorts } from '../environment-machine';
import { buildComputeProviderMutationDetails } from '../mutation-events';
import type {
  ComputeProviderClient,
  ComputeProviderMutationObserver,
} from '../types';
import { loadLocalWorkerReleaseWithVersion } from '../sandbox/utils';
import { getWorkerRelease } from '../sandbox/worker-release-cache';
import { getWorkerReleaseCompatibilityVersion } from '../sandbox/worker-release-selection';
import {
  BOOTSTRAP_RETRY_DELAY_MS,
  isTransientBootstrapError,
  MAX_BOOTSTRAP_ATTEMPTS,
} from '../sandbox/bootstrap-retry';
import {
  type LoadedSandboxBootstrapFiles,
  loadSandboxBootstrapFiles,
} from '../sandbox/bootstrap-files';

import { isAbortError, sleepWithSignal, throwIfAborted } from './abort';
import { cleanupModalInstance } from './cleanup';

const MAX_RETRIES = 3;

const INITIAL_DELAY_MS = 2_000;

const MODAL_FILES_DIR = SANDBOX_FILES_DIR;

const INSTALL_SCRIPT_PATH = `${MODAL_FILES_DIR}/install-worker.sh`;

const WORKER_TARBALL_PATH = `${MODAL_FILES_DIR}/worker.tar.gz`;

type ModalLifecycleClient = Pick<
  ComputeProviderClient,
  | 'vendor'
  | 'createInstance'
  | 'resumeFromSnapshot'
  | 'writeFiles'
  | 'runCommand'
  | 'destroyInstance'
>;

export interface CreateModalMachineOptions {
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
  ports?: number[];
  namedPorts?: NamedPort[];
  proxyPorts?: Record<string, number>;
  timeoutMs?: number;
  localTarballPath?: string;
  createInstanceTimeoutMs?: number;
  bootstrapTimeoutMs?: number;
  tags?: Record<string, string>;
  signal?: AbortSignal;
  computeClient?: ModalLifecycleClient;
  onMutation?: ComputeProviderMutationObserver;
}

export type ModalLaunchOptions =
  | { launchMode: 'fresh'; sourceSnapshotId?: undefined }
  | { launchMode: 'environment_snapshot'; sourceSnapshotId: string }
  | { launchMode: 'task_snapshot'; sourceSnapshotId: string };

export type CreateModalMachineParams = CreateModalMachineOptions &
  ModalLaunchOptions;

export interface ModalMachine {
  machineId: string;
  proxyPorts?: Record<string, number>;
  sourceSnapshotId?: string;
  domain: (port: number) => string;
}

export async function createModalMachine(
  options: CreateModalMachineParams,
): Promise<ModalMachine> {
  const {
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
    ports,
    namedPorts,
    timeoutMs,
    proxyPorts: proxyPortsOverride,
    localTarballPath,
    launchMode,
    sourceSnapshotId,
    createInstanceTimeoutMs,
    bootstrapTimeoutMs,
    tags,
    signal: legacySignal,
    onMutation,
  } = options;

  const createInstanceSignal =
    createInstanceTimeoutMs != null
      ? AbortSignal.timeout(createInstanceTimeoutMs)
      : legacySignal;

  throwIfAborted(createInstanceSignal);

  let tarball: Buffer | undefined;
  let version: string | undefined;

  if (localTarballPath) {
    const localRelease = loadLocalWorkerReleaseWithVersion(localTarballPath);
    tarball = localRelease.archive;
    version = localRelease.version;
  } else {
    const release = await getWorkerRelease();
    tarball = release.archive;
    version = release.version;
  }

  const applicationProductVersion = process.env.RELEASE_PRODUCT_VERSION?.trim();
  const workerCompatibilityVersion =
    getWorkerReleaseCompatibilityVersion(version);
  const applicationCompatibilityVersion = getWorkerReleaseCompatibilityVersion(
    applicationProductVersion,
  );

  if (
    workerCompatibilityVersion &&
    applicationCompatibilityVersion &&
    workerCompatibilityVersion !== applicationCompatibilityVersion
  ) {
    throw new Error(
      `Worker release ${version} is incompatible with application release ${applicationProductVersion}; expected product release family ${applicationCompatibilityVersion}`,
    );
  }

  const workerReleaseTag = version ? `worker-v${version}` : undefined;

  const proxyPorts = proxyPortsOverride ?? generateProxyPorts(namedPorts);

  const effectivePorts =
    namedPorts && namedPorts.length > 0
      ? getExposedPorts(namedPorts, proxyPorts)
      : ports;

  const mutationContext = {
    launchMode: launchMode as ComputeProviderLaunchMode,
    sourceSnapshotId: sourceSnapshotId ?? null,
    ports: effectivePorts ?? [],
    workerReleaseVersion: version ?? null,
    applicationProductVersion: applicationProductVersion ?? null,
  };

  console.log(
    `[createModalMachine] Starting ${JSON.stringify({
      hasLocalTarball: !!localTarballPath,
      hasSourceSnapshot: !!sourceSnapshotId,
      launchMode,
      workerReleaseTag,
      workerReleaseVersion: version,
      applicationProductVersion: applicationProductVersion ?? '(unset)',
      effectivePorts,
      proxyPorts,
      modalEndpoint: modalEndpoint ?? '(default)',
      modalEnvironment: modalEnvironment ?? '(default)',
      modalAppName: modalAppName ?? '(default)',
      modalBaseImageRef,
      tags,
    })}`,
  );

  const computeClient =
    options.computeClient ??
    createComputeProviderClient({
      provider: 'modal',
      config: {
        tokenId: modalTokenId,
        tokenSecret: modalTokenSecret,
        ...(modalEndpoint ? { endpoint: modalEndpoint } : {}),
        ...(modalEnvironment ? { environment: modalEnvironment } : {}),
        ...(modalAppName ? { appName: modalAppName } : {}),
        baseImageRef: modalBaseImageRef,
        ...(modalRegistryUsername
          ? { registryUsername: modalRegistryUsername }
          : {}),
        ...(modalRegistryPassword
          ? { registryPassword: modalRegistryPassword }
          : {}),
        ...(modalEcrOidcRoleArn ? { ecrOidcRoleArn: modalEcrOidcRoleArn } : {}),
        ...(modalEcrRegion ? { ecrRegion: modalEcrRegion } : {}),
        ...(timeoutMs ? { timeoutMs } : {}),
      },
    });

  if (computeClient.vendor !== 'modal' && computeClient.vendor !== 'roomote') {
    throw new Error('createModalMachine requires a Modal compute client');
  }

  let createdMachine:
    | { instanceId: string; domains?: Record<string, string> }
    | undefined;

  for (
    let bootstrapAttempt = 1;
    bootstrapAttempt <= MAX_BOOTSTRAP_ATTEMPTS;
    bootstrapAttempt++
  ) {
    createdMachine = undefined;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      throwIfAborted(createInstanceSignal);

      console.log(
        `[createModalMachine] Attempt ${attempt}/${MAX_RETRIES}: ${sourceSnapshotId ? 'resumeFromSnapshot' : 'createInstance'}`,
      );

      try {
        const operation = sourceSnapshotId
          ? 'resume_from_snapshot'
          : 'create_instance';

        await onMutation?.({
          provider: computeClient.vendor,
          operation,
          eventType: 'started',
          message:
            operation === 'resume_from_snapshot'
              ? `Calling resumeFromSnapshot for Modal instance from snapshot ${sourceSnapshotId}.`
              : 'Calling createInstance for Modal instance.',
          details: buildComputeProviderMutationDetails(
            { ...mutationContext, attempt },
            {},
          ),
        });

        const instance = sourceSnapshotId
          ? await computeClient.resumeFromSnapshot({
              sourceSnapshotId,
              ports: effectivePorts,
              tags,
              metadata: {
                ...(workerReleaseTag ? { workerReleaseTag } : {}),
                ...(timeoutMs ? { timeoutMs: String(timeoutMs) } : {}),
              },
              signal: createInstanceSignal,
            })
          : await computeClient.createInstance({
              ports: effectivePorts,
              tags,
              metadata: {
                ...(workerReleaseTag ? { workerReleaseTag } : {}),
                ...(timeoutMs ? { timeoutMs: String(timeoutMs) } : {}),
              },
              signal: createInstanceSignal,
            });

        await onMutation?.({
          provider: computeClient.vendor,
          operation,
          eventType: 'completed',
          instanceId: instance.instanceId,
          message: `${
            operation === 'resume_from_snapshot'
              ? 'resumeFromSnapshot'
              : 'createInstance'
          } completed for Modal instance ${instance.instanceId}.`,
          details: buildComputeProviderMutationDetails(
            { ...mutationContext, attempt },
            {},
          ),
        });

        createdMachine = {
          instanceId: instance.instanceId,
          domains: instance.domains,
        };

        console.log(
          `[createModalMachine] Instance created ${JSON.stringify({
            instanceId: instance.instanceId,
            domains: instance.domains,
            sourceSnapshotId: instance.sourceSnapshotId,
          })}`,
        );

        break;
      } catch (error) {
        await onMutation?.({
          provider: computeClient.vendor,
          operation: sourceSnapshotId
            ? 'resume_from_snapshot'
            : 'create_instance',
          eventType: 'failed',
          message: `${
            sourceSnapshotId ? 'resumeFromSnapshot' : 'createInstance'
          } failed for Modal instance.`,
          details: buildComputeProviderMutationDetails(
            { ...mutationContext, attempt },
            {
              error: error instanceof Error ? error.message : String(error),
            },
          ),
        });

        const errorInfo =
          error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                code: (error as Error & { code?: string }).code,
                details: (error as Error & { details?: string }).details,
                stack: error.stack,
              }
            : { message: String(error) };

        if (isAbortError(error)) {
          console.warn(
            `[createModalMachine] Aborting retries after cancellation ${JSON.stringify(
              {
                attempt,
                error: errorInfo,
              },
            )}`,
          );

          throw error;
        }

        if (attempt === MAX_RETRIES) {
          console.error(
            `[createModalMachine] Failed after ${MAX_RETRIES} attempts ${JSON.stringify(errorInfo)}`,
          );

          throw error;
        }

        const delayMs = INITIAL_DELAY_MS * Math.pow(2, attempt - 1);

        console.warn(
          `[createModalMachine] Attempt ${attempt}/${MAX_RETRIES} failed, retrying in ${delayMs}ms ${JSON.stringify(errorInfo)}`,
        );

        await sleepWithSignal(delayMs, createInstanceSignal);
      }
    }

    if (!createdMachine) {
      throw new Error('Failed to create modal instance');
    }

    const bootstrapSignal =
      bootstrapTimeoutMs != null
        ? AbortSignal.timeout(bootstrapTimeoutMs)
        : legacySignal;

    let bootstrapPhase = 'load-files';

    try {
      const { files: filesToWrite } = loadModalFiles();

      if (tarball) {
        filesToWrite.push({ path: WORKER_TARBALL_PATH, content: tarball });
        console.log(
          `[createModalMachine] Worker tarball added ${JSON.stringify({
            path: WORKER_TARBALL_PATH,
            sizeBytes: tarball.byteLength,
          })}`,
        );
      }

      if (filesToWrite.length > 0) {
        bootstrapPhase = 'write-files';

        await onMutation?.({
          provider: computeClient.vendor,
          operation: 'write_files',
          eventType: 'started',
          instanceId: createdMachine.instanceId,
          message: `Calling writeFiles for Modal instance ${createdMachine.instanceId}.`,
          details: buildComputeProviderMutationDetails(mutationContext, {
            phase: 'bootstrap_upload',
            fileCount: filesToWrite.length,
            filePaths: filesToWrite.map((file) => file.path),
          }),
        });

        await computeClient.writeFiles({
          instanceId: createdMachine.instanceId,
          files: filesToWrite,
          signal: bootstrapSignal,
        });

        await onMutation?.({
          provider: computeClient.vendor,
          operation: 'write_files',
          eventType: 'completed',
          instanceId: createdMachine.instanceId,
          message: `writeFiles completed for Modal instance ${createdMachine.instanceId}.`,
          details: buildComputeProviderMutationDetails(mutationContext, {
            phase: 'bootstrap_upload',
            fileCount: filesToWrite.length,
            filePaths: filesToWrite.map((file) => file.path),
          }),
        });
      }

      bootstrapPhase = 'install-worker';

      console.log(
        `[createModalMachine] Running install script: sh ${INSTALL_SCRIPT_PATH}`,
      );

      await onMutation?.({
        provider: computeClient.vendor,
        operation: 'run_command',
        eventType: 'started',
        instanceId: createdMachine.instanceId,
        message: `Calling runCommand for Modal instance ${createdMachine.instanceId}.`,
        details: buildComputeProviderMutationDetails(mutationContext, {
          phase: 'install_worker',
          command: 'bash',
          args: [INSTALL_SCRIPT_PATH],
        }),
      });

      const installResult = await computeClient.runCommand({
        instanceId: createdMachine.instanceId,
        cmd: 'bash',
        args: [INSTALL_SCRIPT_PATH],
        ...(tarball
          ? {
              env: {
                WORKER_RELEASE_ARCHIVE_PATH: WORKER_TARBALL_PATH,
                ...(applicationProductVersion
                  ? {
                      ROOMOTE_APPLICATION_PRODUCT_VERSION:
                        applicationProductVersion,
                    }
                  : {}),
              },
            }
          : {}),
        signal: bootstrapSignal,
      });

      await onMutation?.({
        provider: computeClient.vendor,
        operation: 'run_command',
        eventType: 'completed',
        instanceId: createdMachine.instanceId,
        message: `runCommand completed for Modal instance ${createdMachine.instanceId}.`,
        details: buildComputeProviderMutationDetails(mutationContext, {
          phase: 'install_worker',
          command: 'bash',
          args: [INSTALL_SCRIPT_PATH],
          exitCode: installResult.exitCode,
        }),
      });

      if (installResult.exitCode !== 0) {
        throw new Error(
          `Modal worker install failed with exit code ${installResult.exitCode ?? 'null'}: ${installResult.stderr ?? installResult.stdout ?? 'no output'}`,
        );
      }
    } catch (error) {
      if (bootstrapPhase === 'write-files') {
        await onMutation?.({
          provider: computeClient.vendor,
          operation: 'write_files',
          eventType: 'failed',
          instanceId: createdMachine.instanceId,
          message: `writeFiles failed for Modal instance ${createdMachine.instanceId}.`,
          details: buildComputeProviderMutationDetails(mutationContext, {
            phase: 'bootstrap_upload',
            error: error instanceof Error ? error.message : String(error),
          }),
        });
      } else if (bootstrapPhase === 'install-worker') {
        await onMutation?.({
          provider: computeClient.vendor,
          operation: 'run_command',
          eventType: 'failed',
          instanceId: createdMachine.instanceId,
          message: `runCommand failed for Modal instance ${createdMachine.instanceId}.`,
          details: buildComputeProviderMutationDetails(mutationContext, {
            phase: 'install_worker',
            command: 'bash',
            args: [INSTALL_SCRIPT_PATH],
            error: error instanceof Error ? error.message : String(error),
          }),
        });
      }

      await cleanupModalInstance({
        computeClient,
        instanceId: createdMachine.instanceId,
        phase: bootstrapPhase,
        error,
        logPrefix: 'createModalMachine',
        onMutation,
        ...mutationContext,
      });

      if (
        isAbortError(error) ||
        bootstrapAttempt === MAX_BOOTSTRAP_ATTEMPTS ||
        !isTransientBootstrapError(error)
      ) {
        throw error;
      }

      console.warn(
        `[createModalMachine] Bootstrap attempt ${bootstrapAttempt}/${MAX_BOOTSTRAP_ATTEMPTS} failed in phase ${bootstrapPhase}; retrying with a fresh instance in ${BOOTSTRAP_RETRY_DELAY_MS}ms ${JSON.stringify(
          { error: error instanceof Error ? error.message : String(error) },
        )}`,
      );
      await sleepWithSignal(BOOTSTRAP_RETRY_DELAY_MS, createInstanceSignal);
      continue;
    }

    break;
  }

  if (!createdMachine) {
    throw new Error('Instance bootstrap did not produce a machine');
  }

  const bootstrappedMachine = createdMachine;

  return {
    machineId: bootstrappedMachine.instanceId,
    proxyPorts,
    ...(sourceSnapshotId ? { sourceSnapshotId } : {}),
    domain: (port: number) => {
      const fromResponse =
        bootstrappedMachine.domains?.[port.toString()] ??
        bootstrappedMachine.domains?.[`${port}`];

      if (fromResponse) {
        return fromResponse;
      }

      return `https://${bootstrappedMachine.instanceId}-${port}.modal.run`;
    },
  };
}

function loadModalFiles(): LoadedSandboxBootstrapFiles {
  const loadedFiles = loadSandboxBootstrapFiles(MODAL_FILES_DIR);

  if (loadedFiles.ignoredFiles.length > 0) {
    console.log(
      `[createModalMachine] Ignoring non-bootstrap Modal files ${JSON.stringify(
        {
          localDir: loadedFiles.localDir,
          ignoredFiles: loadedFiles.ignoredFiles,
        },
      )}`,
    );
  }

  return loadedFiles;
}
