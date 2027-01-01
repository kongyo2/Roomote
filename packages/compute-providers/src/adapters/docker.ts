import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DOCKER_CAPABILITIES as DOCKER_CAPABILITIES_VALUE } from '@roomote/types';
import type { ComputeProvider } from '@roomote/types';

import { unsupported } from '../errors';
import { removeLegacyCredentialEgressHostPolicy } from '../credential-egress-legacy-cleanup';
import type {
  CommandOutputEvent,
  ComputeProviderClient,
  CreateInstanceInput,
  CreateSnapshotInput,
  CreateSnapshotResult,
  CreatedInstance,
  DestroyInstanceInput,
  DestroyInstanceResult,
  EnterStandbyInput,
  EnterStandbyResult,
  GetCommandOutputInput,
  GetInstanceStatusInput,
  GetInstanceStatusResult,
  InstanceSummary,
  ListInstancesInput,
  ResumeInstanceInput,
  ResumeFromStandbyInput,
  RunCommandInput,
  RunCommandResult,
  StreamCommandOutputInput,
  WriteFileInput,
} from '../types';

const execFileAsync = promisify(execFile);
const DOCKER_WORKER_CONTAINER_PREFIX = 'roomote-worker-';

type DockerCommand = typeof docker;

function getTaskDaemonContainerName(instanceId: string): string {
  return `${instanceId}-docker`;
}

function getTaskWorkspaceVolumeName(instanceId: string): string {
  return `${instanceId}-workspace`;
}

/** Session-egress connector sidecar (controller-provisioned, keys never in the worker). */
function getCredentialEgressConnectorContainerName(instanceId: string): string {
  return `${instanceId}-connector`;
}

async function docker(
  args: string[],
  options: { signal?: AbortSignal; allowFailure?: boolean } = {},
): Promise<string> {
  try {
    const { stdout } = await execFileAsync('docker', args, {
      maxBuffer: 10 * 1024 * 1024,
      signal: options.signal,
    });
    return stdout.trim();
  } catch (error) {
    if (options.allowFailure) return '';
    throw error;
  }
}

/**
 * Whether the command failed because there is no such container. A missing
 * docker CLI counts too: this deployment has no containers it could manage. An
 * unreachable daemon does not ("no such file or directory" for its socket).
 */
function isMissingContainerError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message, stderr } = error as {
    code?: unknown;
    message?: unknown;
    stderr?: unknown;
  };
  return (
    code === 'ENOENT' ||
    /no such (object|container)/i.test(`${stderr ?? ''}\n${message ?? ''}`)
  );
}

function getSourceRunId(instanceId: string): number | null {
  if (!instanceId.startsWith(DOCKER_WORKER_CONTAINER_PREFIX)) return null;
  const runId = Number(instanceId.slice(DOCKER_WORKER_CONTAINER_PREFIX.length));
  return Number.isInteger(runId) ? runId : null;
}

async function removeTaskNetwork(
  taskNetwork: string,
  signal: AbortSignal | undefined,
  runDocker: DockerCommand,
): Promise<void> {
  const output = await runDocker(['network', 'inspect', taskNetwork], {
    signal,
    allowFailure: true,
  });
  let containerIds: string[] = [];
  let network:
    | {
        Id?: string;
        Labels?: Record<string, string> | null;
        Options?: Record<string, string>;
      }
    | undefined;

  try {
    const networks = JSON.parse(output) as Array<{
      Containers?: Record<string, unknown> | null;
      Id?: string;
      Labels?: Record<string, string> | null;
      Options?: Record<string, string>;
    }>;
    network = networks[0];
    containerIds = Object.keys(networks[0]?.Containers ?? {});
  } catch {
    // Missing networks and transient inspect failures are handled by the
    // idempotent remove below.
  }

  for (const containerId of containerIds) {
    await runDocker(['network', 'disconnect', '-f', taskNetwork, containerId], {
      signal,
      allowFailure: true,
    });
  }

  if (network) await removeLegacyCredentialEgressHostPolicy(network, runDocker);

  await runDocker(['network', 'rm', taskNetwork], {
    signal,
    allowFailure: true,
  });
}

/**
 * Idempotent. Rejects when the worker container itself could not be removed,
 * so callers retry instead of recording it as gone.
 */
export async function destroyDockerInstance(
  input: DestroyInstanceInput,
  runDocker: DockerCommand = docker,
): Promise<DestroyInstanceResult> {
  const sourceRunId = getSourceRunId(input.instanceId);
  await runDocker(['rm', '-f', `${input.instanceId}-egress-policy`], {
    signal: input.signal,
    allowFailure: true,
  });
  await runDocker(['rm', '-f', getTaskDaemonContainerName(input.instanceId)], {
    signal: input.signal,
    allowFailure: true,
  });
  await runDocker(
    ['rm', '-f', getCredentialEgressConnectorContainerName(input.instanceId)],
    { signal: input.signal, allowFailure: true },
  );
  try {
    await runDocker(['rm', '-f', input.instanceId], { signal: input.signal });
  } catch (error) {
    if (!isMissingContainerError(error)) throw error;
  }
  if (sourceRunId !== null) {
    await removeTaskNetwork(
      `roomote-task-${sourceRunId}`,
      input.signal,
      runDocker,
    );
  }
  await runDocker(
    ['volume', 'rm', '-f', getTaskWorkspaceVolumeName(input.instanceId)],
    {
      signal: input.signal,
      allowFailure: true,
    },
  );
  return {};
}

/** Rejects when Docker could not be asked; a missing container is `unknown`. */
export async function getDockerInstanceStatus(
  input: GetInstanceStatusInput,
  runDocker: DockerCommand = docker,
): Promise<GetInstanceStatusResult> {
  let state: string;
  try {
    // Not a bare `inspect`: for a missing container that also probes plugins,
    // which the bundled Docker socket proxy answers with 403, not "no such".
    state = await runDocker(
      [
        'container',
        'inspect',
        '--format',
        '{{.State.Status}}',
        input.instanceId,
      ],
      { signal: input.signal },
    );
  } catch (error) {
    if (!isMissingContainerError(error)) throw error;
    return { status: 'unknown' };
  }

  return {
    status:
      state === 'running'
        ? 'running'
        : state === 'created' || state === 'restarting'
          ? 'pending'
          : state === 'exited' || state === 'dead'
            ? 'stopped'
            : 'unknown',
  };
}

export class DockerClient implements ComputeProviderClient {
  public readonly vendor: ComputeProvider = 'docker';
  public readonly capabilities = DOCKER_CAPABILITIES_VALUE;

  public listInstances(_input: ListInstancesInput): Promise<InstanceSummary[]> {
    return Promise.resolve([]);
  }

  public getInstanceStatus(
    input: GetInstanceStatusInput,
  ): Promise<GetInstanceStatusResult> {
    return getDockerInstanceStatus(input);
  }

  public createInstance(_input: CreateInstanceInput): Promise<CreatedInstance> {
    return unsupported(this.vendor, 'createInstance');
  }

  public async destroyInstance(
    input: DestroyInstanceInput,
  ): Promise<DestroyInstanceResult> {
    return destroyDockerInstance(input);
  }

  public async enterStandby(
    input: EnterStandbyInput,
  ): Promise<EnterStandbyResult> {
    await docker(
      ['stop', '--time', '10', getTaskDaemonContainerName(input.instanceId)],
      {
        signal: input.signal,
        allowFailure: true,
      },
    );
    await docker(['stop', '--time', '10', input.instanceId], {
      signal: input.signal,
    });
    // The connector holds this generation's client certificate; the resume
    // path registers a new generation and provisions a fresh connector.
    await docker(
      ['rm', '-f', getCredentialEgressConnectorContainerName(input.instanceId)],
      { signal: input.signal, allowFailure: true },
    );
    return { resumeHandle: input.instanceId };
  }

  public async resumeFromStandby(
    input: ResumeFromStandbyInput,
  ): Promise<CreatedInstance> {
    await docker(['start', input.resumeHandle], { signal: input.signal });
    await docker(['start', getTaskDaemonContainerName(input.resumeHandle)], {
      signal: input.signal,
      allowFailure: true,
    });
    return {
      instanceId: input.resumeHandle,
      sourceSnapshotId: input.resumeHandle,
      status: 'running',
    };
  }

  public runCommand(_input: RunCommandInput): Promise<RunCommandResult> {
    return unsupported(this.vendor, 'runCommand');
  }

  public streamCommandOutput(
    _input: StreamCommandOutputInput,
  ): AsyncIterable<CommandOutputEvent> {
    return unsupported(this.vendor, 'streamCommandOutput');
  }

  public getCommandOutput(_input: GetCommandOutputInput): Promise<string> {
    return unsupported(this.vendor, 'getCommandOutput');
  }

  public writeFiles(_input: WriteFileInput): Promise<void> {
    return unsupported(this.vendor, 'writeFiles');
  }

  public createSnapshot(
    _input: CreateSnapshotInput,
  ): Promise<CreateSnapshotResult> {
    return unsupported(this.vendor, 'createSnapshot');
  }

  public resumeFromSnapshot(
    _input: ResumeInstanceInput,
  ): Promise<CreatedInstance> {
    return unsupported(this.vendor, 'resumeFromSnapshot');
  }
}
