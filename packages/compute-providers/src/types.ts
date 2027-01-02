import type { ComputeProvider } from '@roomote/types';

export type {
  ComputeProviderMutationEvent,
  ComputeProviderMutationObserver,
  ComputeProviderMutationOperation,
} from '@roomote/types';

export type ComputeInstanceStatus =
  | 'pending'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'snapshotting'
  | 'unknown';

import type { ComputeProviderCapabilities } from '@roomote/types';

export type { ComputeProviderCapabilities } from '@roomote/types';

export interface CreateInstanceInput {
  idempotencyKey?: string;
  ports?: number[];
  metadata?: Record<string, string>;
  tags?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ResumeInstanceInput extends CreateInstanceInput {
  sourceSnapshotId: string;
}

export interface EnterStandbyInput {
  instanceId: string;
  commandId?: string;
  signal?: AbortSignal;
}

export interface EnterStandbyResult {
  resumeHandle: string;
  usageObservation?: ComputeUsageObservation;
}

export interface ResumeFromStandbyInput extends CreateInstanceInput {
  resumeHandle: string;
}

export interface CreatedInstance {
  instanceId: string;
  status?: ComputeInstanceStatus;
  sourceSnapshotId?: string;
  domains?: Record<string, string>;
}

export interface DestroyInstanceInput {
  instanceId: string;
  signal?: AbortSignal;
}

export interface ComputeUsageObservation {
  activeCpuDurationMs?: number;
  networkTransfer?: {
    ingress: number;
    egress: number;
  };
}

export interface DestroyInstanceResult {
  usageObservation?: ComputeUsageObservation;
}

export type OutputCallback = (event: CommandOutputEvent) => void;

export interface CommandExitEvent {
  exitCode: number;
}

export type ExitCallback = (event: CommandExitEvent) => void | Promise<void>;

export interface RunCommandInput {
  instanceId: string;
  cmd: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  detached?: boolean;
  signal?: AbortSignal;
  onOutput?: OutputCallback;
  onExit?: ExitCallback;
}

export interface RunCommandResult {
  commandId?: string;
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
}

export interface CommandOutputEvent {
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface StreamCommandOutputInput {
  instanceId: string;
  commandId: string;
  signal?: AbortSignal;
}

export interface GetCommandOutputInput {
  instanceId: string;
  commandId: string;
  stream?: 'stdout' | 'stderr' | 'both';
  signal?: AbortSignal;
}

export interface GetInstanceStatusInput {
  instanceId: string;
  signal?: AbortSignal;
}

export interface GetInstanceStatusResult {
  status: ComputeInstanceStatus;
  timeoutRemainingMs?: number;
}

export interface GetInstanceDomainsInput {
  instanceId: string;
  ports: number[];
  signal?: AbortSignal;
}

export interface GetInstanceDomainsResult {
  domains: Record<string, string>;
}

export interface WriteFileInput {
  instanceId: string;
  files: { path: string; content: Buffer }[];
  signal?: AbortSignal;
}

export interface CreateSnapshotInput {
  instanceId: string;
  signal?: AbortSignal;
  onSnapshotCreated?: (snapshotId: string) => Promise<void>;
}

export interface CreateSnapshotResult {
  snapshotId: string;
  usageObservation?: ComputeUsageObservation;
}

export interface SourceInstanceSnapshot {
  snapshotId: string;
  sourceInstanceId: string;
  status: 'created' | 'failed' | 'deleted';
  createdAt: Date;
  expiresAt?: Date;
}

export interface FindSnapshotBySourceInstanceInput {
  instanceId: string;
  since?: Date;
  until?: Date;
  signal?: AbortSignal;
}

export interface InstanceSummary {
  instanceId: string;
  status: ComputeInstanceStatus;
  timeoutRemainingMs: number;
  createdAt?: Date;
}

export interface ListInstancesInput {
  signal?: AbortSignal;
}

export interface ComputeProviderClient {
  readonly vendor: ComputeProvider;
  readonly capabilities: ComputeProviderCapabilities;

  listInstances(input: ListInstancesInput): Promise<InstanceSummary[]>;

  getInstanceStatus(
    input: GetInstanceStatusInput,
  ): Promise<GetInstanceStatusResult>;
  getInstanceDomains?(
    input: GetInstanceDomainsInput,
  ): Promise<GetInstanceDomainsResult>;
  createInstance(input: CreateInstanceInput): Promise<CreatedInstance>;
  destroyInstance(input: DestroyInstanceInput): Promise<DestroyInstanceResult>;

  runCommand(input: RunCommandInput): Promise<RunCommandResult>;
  streamCommandOutput(
    input: StreamCommandOutputInput,
  ): AsyncIterable<CommandOutputEvent>;
  getCommandOutput(input: GetCommandOutputInput): Promise<string>;

  writeFiles(input: WriteFileInput): Promise<void>;

  createSnapshot(input: CreateSnapshotInput): Promise<CreateSnapshotResult>;
  findSnapshotBySourceInstance?(
    input: FindSnapshotBySourceInstanceInput,
  ): Promise<SourceInstanceSnapshot | null>;
  resumeFromSnapshot(input: ResumeInstanceInput): Promise<CreatedInstance>;
  enterStandby?(input: EnterStandbyInput): Promise<EnterStandbyResult>;
  resumeFromStandby?(input: ResumeFromStandbyInput): Promise<CreatedInstance>;
}

export interface ModalConfig {
  vendor?: Extract<ComputeProvider, 'modal' | 'roomote'>;
  tokenId: string;
  tokenSecret: string;
  endpoint?: string;
  environment?: string;
  appName?: string;
  baseImageRef: string;
  registryUsername?: string;
  registryPassword?: string;
  ecrOidcRoleArn?: string;
  ecrRegion?: string;
  regions?: string[];
  timeoutMs?: number;
  cpu?: number;
  cpuLimit?: number;
  memoryMiB?: number;
  memoryLimitMiB?: number;
  vmRuntime?: boolean;
}

export interface RoomoteBrokerConfig {
  brokerUrl: string;
  tenantId: string;
  brokerKey: string;
  baseImageRef: string;
  regions?: string[];
  timeoutMs?: number;
  cpu?: number;
  cpuLimit?: number;
  memoryMiB?: number;
  memoryLimitMiB?: number;
  vmRuntime?: boolean;
  fetchImpl?: typeof fetch;
}

export interface DockerConfig {
  image?: string;
}

export interface DaytonaConfig {
  apiKey: string;
  apiUrl?: string;
  target?: string;
  snapshotName: string;
  timeoutMs?: number;
  memoryGiB?: number;
}

export interface E2bConfig {
  apiKey: string;
  domain?: string;
  templateId: string;
  timeoutMs?: number;
}

export interface AzureConfig {
  subscriptionId: string;
  resourceGroup: string;
  sandboxGroup: string;
  region: string;
  diskImage: string;
  managedIdentityClientId?: string;
  servicePrincipal?: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
  };
  timeoutMs?: number;
  autoSuspendSeconds?: number;
  size?: 'XS' | 'S' | 'M' | 'L' | 'XL';
  cpuMillicores?: number;
  memoryMiB?: number;
  diskSize?: string;
  egressTrafficInspection?: 'Legacy' | 'Full' | 'Partial' | 'None';
  tokenProvider?: { getToken(): Promise<string> };
  fetchImpl?: typeof fetch;
}

export interface BlaxelConfig {
  apiKey: string;
  workspace: string;
  image: string;
  region?: string;
  memoryMiB?: number;
  timeoutMs?: number;
  standbyTtlMs?: number;
}

export interface BoxConfig {
  apiKey: string;
  boxApiBaseUrl?: string;
  timeoutMs?: number;
  machineType?: 'small' | 'default' | 'large';
  readinessTimeoutMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export type ComputeProviderFactoryOptions = (
  | {
      provider: 'modal';
      config?: ModalConfig;
    }
  | {
      provider: 'roomote';
      config?: ModalConfig;
    }
  | {
      provider: 'docker';
      config?: DockerConfig;
    }
  | {
      provider: 'daytona';
      config?: DaytonaConfig;
    }
  | {
      provider: 'e2b';
      config?: E2bConfig;
    }
  | {
      provider: 'blaxel';
      config?: BlaxelConfig;
    }
  | {
      provider: 'box';
      config?: BoxConfig;
    }
  | {
      provider: 'azure';
      config?: AzureConfig;
    }
) & {
  envFallback?: Partial<Record<string, string>>;
};
