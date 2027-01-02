import {
  computeProviders,
  isComputeProvider,
  type ComputeProvider,
} from './compute-providers';
import { DISTRIBUTION_GITHUB_REPOSITORY } from './constants';

export type SetupComputeFieldCategory = 'credential' | 'infrastructure';

export type SetupComputeFieldDescriptor = {
  envVarName: string;
  label: string;
  required?: boolean;
  secret?: boolean;
  category: SetupComputeFieldCategory;
  advanced?: boolean;
  input?:
    | {
        type: 'number';
        min?: number;
        max?: number;
        step?: number;
        placeholder?: string;
      }
    | {
        type: 'select';
        options: readonly { value: string; label?: string }[];
        placeholder?: string;
      };
  helpText?: string;
};

export function getComputeFieldValidationError(
  field: SetupComputeFieldDescriptor,
  value: string,
): string | null {
  if (!field.input || value.length === 0) {
    return null;
  }

  if (field.input.type === 'select') {
    return field.input.options.some((option) => option.value === value)
      ? null
      : `${field.label} must be one of: ${field.input.options.map((option) => option.value).join(', ')}.`;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return `${field.label} must be a number.`;
  }
  if (field.input.step === 1 && !Number.isInteger(parsed)) {
    return `${field.label} must be a whole number.`;
  }
  if (field.input.min !== undefined && parsed < field.input.min) {
    return `${field.label} must be at least ${field.input.min}.`;
  }
  if (field.input.max !== undefined && parsed > field.input.max) {
    return `${field.label} must be at most ${field.input.max}.`;
  }

  return null;
}

export function isComputeInfrastructureField(
  field: Pick<SetupComputeFieldDescriptor, 'category'>,
): boolean {
  return field.category === 'infrastructure';
}

export function isComputeCredentialField(
  field: Pick<SetupComputeFieldDescriptor, 'category'>,
): boolean {
  return field.category === 'credential';
}

export type SetupComputeProviderDescriptor = {
  provider: ComputeProvider;
  label: string;
  description: string;
  supportsSnapshots: boolean;
  comment?: string;
  fields: readonly SetupComputeFieldDescriptor[];
};

export type SetupComputeFieldStatus = SetupComputeFieldDescriptor & {
  runtimeSatisfied: boolean;
  savedSatisfied: boolean;
  savedValue?: string | null;
  defaultSatisfied: boolean;
  setupProvisionable: boolean;
};

export type SetupComputeProviderStatus = Omit<
  SetupComputeProviderDescriptor,
  'fields'
> & {
  fields: SetupComputeFieldStatus[];
  runtimeConfigSatisfied: boolean;
  savedConfigSatisfied: boolean;
  configSatisfied: boolean;
  infrastructureSatisfied: boolean;
};

export type SetupComputeWorkerImageStatus = {
  envVarName: typeof SHARED_WORKER_IMAGE_ENV_VAR;
  label: string;
  runtimeSatisfied: boolean;
  savedSatisfied: boolean;
  hostedImageRef: string | null;
  hostedReady: boolean;
};

export type SetupComputeStatus = {
  selectedProvider: ComputeProvider | null;
  preselectedProvider: ComputeProvider;
  runtimeDefaultProvider: ComputeProvider | null;
  persistedDefaultProvider: ComputeProvider | null;
  providers: SetupComputeProviderStatus[];
  workerImage: SetupComputeWorkerImageStatus;
  setupSatisfied: boolean;
  excludedProviders?: ComputeProvider[];
  setupSatisfiedByRuntimeEnv: boolean;
};

export type DeploymentComputeConfig = {
  defaultProvider: ComputeProvider | null;
  excludedProviders: ComputeProvider[];
};

export const SETUP_COMPUTE_PROVIDER_IDS = computeProviders;

export const DEFAULT_SETUP_COMPUTE_PROVIDER_ID: ComputeProvider = 'docker';

export const DEFAULT_LOCAL_DOCKER_WORKER_IMAGE = 'roomote-worker:local';

export const SHARED_WORKER_IMAGE_ENV_VAR = 'DOCKER_WORKER_IMAGE';

export function parseExcludedComputeProviders(
  value: string | null | undefined,
): Set<ComputeProvider> {
  if (!value) {
    return new Set();
  }

  return new Set(
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter(isComputeProvider),
  );
}

export function pickPreferredConfiguredComputeProvider(
  providers: readonly ComputeProvider[],
): ComputeProvider | undefined {
  if (providers.length === 0) {
    return undefined;
  }

  const available = new Set(providers);
  const catalogOrdered = SETUP_COMPUTE_PROVIDER_CATALOG.map(
    (descriptor) => descriptor.provider,
  ).filter((provider) => available.has(provider));
  const cloudProviders = catalogOrdered.filter(
    (provider) => provider !== DEFAULT_SETUP_COMPUTE_PROVIDER_ID,
  );

  if (cloudProviders.length > 0) {
    return cloudProviders[cloudProviders.length - 1];
  }

  return catalogOrdered[0];
}

export function getDefaultAvailableComputeProvider(
  excludedProviders: ReadonlySet<ComputeProvider> = new Set(),
  availableProviders?: Iterable<{
    provider: ComputeProvider;
    configSatisfied: boolean;
  }>,
): ComputeProvider {
  if (availableProviders !== undefined) {
    const satisfiedProviders = Array.from(availableProviders)
      .filter(
        (provider) =>
          !excludedProviders.has(provider.provider) &&
          provider.configSatisfied !== false,
      )
      .map((provider) => provider.provider);

    const preferred =
      pickPreferredConfiguredComputeProvider(satisfiedProviders);
    if (preferred) {
      return preferred;
    }

    return DEFAULT_SETUP_COMPUTE_PROVIDER_ID;
  }

  if (!excludedProviders.has(DEFAULT_SETUP_COMPUTE_PROVIDER_ID)) {
    return DEFAULT_SETUP_COMPUTE_PROVIDER_ID;
  }

  return (
    SETUP_COMPUTE_PROVIDER_CATALOG.find(
      (provider) =>
        !excludedProviders.has(provider.provider) &&
        provider.fields.some(isComputeOperatorEditableField),
    )?.provider ?? DEFAULT_SETUP_COMPUTE_PROVIDER_ID
  );
}

export const SETUP_COMPUTE_PROVIDER_CATALOG = [
  {
    provider: 'roomote',
    label: 'Roomote Cloud',
    description:
      'Managed sandboxes preconfigured by your deployment, with snapshot support. Nothing to set up.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'ROOMOTE_CLOUD_TOKEN_ID',
        label: 'Roomote Cloud Token ID',
        category: 'infrastructure',
      },
      {
        envVarName: 'ROOMOTE_CLOUD_TOKEN_SECRET',
        label: 'Roomote Cloud Token Secret',
        secret: true,
        category: 'infrastructure',
      },
      {
        envVarName: 'ROOMOTE_CLOUD_BACKEND',
        label: 'Roomote Cloud Backend',
        required: false,
        category: 'infrastructure',
      },
      {
        envVarName: 'ROOMOTE_CLOUD_SLUG',
        label: 'Roomote Cloud Slug',
        required: false,
        category: 'infrastructure',
      },
      {
        envVarName: 'ROOMOTE_CLOUD_APP_NAME',
        label: 'Roomote Cloud App Name',
        required: false,
        category: 'infrastructure',
      },
      {
        envVarName: 'ROOMOTE_CLOUD_BROKER_URL',
        label: 'Roomote Cloud Broker URL',
        required: false,
        category: 'infrastructure',
      },
      {
        envVarName: 'MODAL_BASE_IMAGE_REF',
        label: 'Base Image Reference',
        category: 'infrastructure',
      },
    ],
  },
  {
    provider: 'modal',
    label: 'Modal',
    description:
      'Hosted Modal sandboxes with snapshot support. Requires a Modal token pair.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'MODAL_TOKEN_ID',
        label: 'Modal Token ID',
        category: 'credential',
      },
      {
        envVarName: 'MODAL_TOKEN_SECRET',
        label: 'Modal Token Secret',
        secret: true,
        category: 'credential',
      },
      {
        envVarName: 'MODAL_BASE_IMAGE_REF',
        label: 'Base Image Reference',
        category: 'infrastructure',
      },
      {
        envVarName: 'MODAL_REGIONS',
        label: 'Modal Regions',
        required: false,
        secret: false,
        category: 'infrastructure',
        advanced: true,
      },
    ],
  },
  {
    provider: 'e2b',
    label: 'E2B',
    description:
      'Hosted E2B sandboxes with snapshot support and API-key-only onboarding.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'E2B_API_KEY',
        label: 'E2B API Key',
        secret: true,
        category: 'credential',
      },
      {
        envVarName: 'E2B_TEMPLATE_ID',
        label: 'Worker Template ID',
        category: 'infrastructure',
      },
      {
        envVarName: 'E2B_DOMAIN',
        label: 'E2B Domain',
        required: false,
        category: 'infrastructure',
        advanced: true,
      },
    ],
  },
  {
    provider: 'daytona',
    label: 'Daytona',
    description:
      'Hosted Daytona sandboxes with snapshot support and API-key-only onboarding.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'DAYTONA_API_KEY',
        label: 'Daytona API Key',
        secret: true,
        category: 'credential',
      },
      {
        envVarName: 'DAYTONA_SNAPSHOT_NAME',
        label: 'Worker Snapshot Name',
        category: 'infrastructure',
      },
      {
        envVarName: 'DAYTONA_API_URL',
        label: 'Daytona API URL',
        required: false,
        category: 'infrastructure',
        advanced: true,
      },
      {
        envVarName: 'DAYTONA_TARGET',
        label: 'Daytona Region',
        required: false,
        category: 'infrastructure',
        advanced: true,
      },
    ],
  },
  {
    provider: 'blaxel',
    label: 'Blaxel',
    description:
      'Hosted Blaxel sandboxes with bounded standby retention and fast resume.',
    supportsSnapshots: false,
    fields: [
      {
        envVarName: 'BL_API_KEY',
        label: 'Blaxel API Key',
        secret: true,
        category: 'credential',
      },
      {
        envVarName: 'BL_WORKSPACE',
        label: 'Blaxel Workspace',
        category: 'credential',
      },
      {
        envVarName: 'BLAXEL_IMAGE',
        label: 'Worker Image',
        category: 'infrastructure',
      },
      {
        envVarName: 'BLAXEL_REGION',
        label: 'Blaxel Region',
        required: false,
        category: 'infrastructure',
        advanced: true,
      },
      {
        envVarName: 'BLAXEL_STANDBY_MAX_COUNT',
        label: 'Maximum retained tasks',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: { type: 'number', min: 0, step: 1, placeholder: '25' },
        helpText: 'Defaults to 25. Set to 0 to disable standby retention.',
      },
      {
        envVarName: 'BLAXEL_STANDBY_MAX_AGE_HOURS',
        label: 'Retention period (hours)',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: {
          type: 'number',
          min: 1,
          max: 168,
          step: 1,
          placeholder: '168',
        },
        helpText:
          'Defaults to 168 hours (7 days), Blaxel’s maximum standby TTL.',
      },
    ],
  },
  {
    provider: 'box',
    label: 'Box',
    description:
      'Hosted task sandboxes with API-key setup, private previews, Docker projects, environment snapshots, and same-sandbox task resume.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'BOX_API_KEY',
        label: 'Box API Key',
        secret: true,
        category: 'credential',
      },
      {
        envVarName: 'BOX_API_BASE_URL',
        label: 'Box API Base URL',
        required: false,
        category: 'infrastructure',
        advanced: true,
        helpText: 'Leave blank to use the Box service default.',
      },
      {
        envVarName: 'BOX_MACHINE_TYPE',
        label: 'Machine type',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: {
          type: 'select',
          options: [
            { value: 'small', label: 'Small' },
            { value: 'default', label: 'Default' },
            { value: 'large', label: 'Large' },
          ],
          placeholder: 'Provider default',
        },
      },
      {
        envVarName: 'BOX_TIMEOUT_MS',
        label: 'Active timeout (milliseconds)',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: { type: 'number', min: 1, step: 1 },
        helpText:
          'Defaults to 2 hours, the free-trial maximum. Paid Box accounts can set a higher value.',
      },
      {
        envVarName: 'BOX_STANDBY_MAX_COUNT',
        label: 'Maximum retained tasks',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: { type: 'number', min: 0, step: 1 },
        helpText: 'Set to 0 to disable standby retention.',
      },
      {
        envVarName: 'BOX_STANDBY_MAX_AGE_HOURS',
        label: 'Retention period (hours)',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: { type: 'number', min: 1 },
      },
    ],
  },
  {
    provider: 'azure',
    label: 'Azure Container Apps',
    description:
      'Azure Container Apps sandboxes (preview) with memory+disk snapshots and sub-second suspend/resume standby. Auth via service principal, managed identity, or ambient az login — no API key. Requires an Azure sandbox group.',
    supportsSnapshots: true,
    fields: [
      {
        envVarName: 'AZURE_SUBSCRIPTION_ID',
        label: 'Azure Subscription ID',
        category: 'credential',
      },
      {
        envVarName: 'AZURE_RESOURCE_GROUP',
        label: 'Azure Resource Group',
        category: 'credential',
      },
      {
        envVarName: 'AZURE_SANDBOX_GROUP',
        label: 'Sandbox Group Name',
        category: 'credential',
      },
      {
        envVarName: 'AZURE_SANDBOX_REGION',
        label: 'Sandbox Region',
        category: 'credential',
      },
      {
        envVarName: 'AZURE_SANDBOX_DISK_IMAGE',
        label: 'Worker Disk Image',
        category: 'infrastructure',
      },
      {
        envVarName: 'AZURE_CLIENT_ID',
        label: 'Managed Identity / Service Principal Client ID',
        required: false,
        category: 'credential',
        advanced: true,
        helpText:
          'Set this for a user-assigned managed identity, or use it with the tenant ID and client secret for service principal authentication. Leave blank for ambient az login or a system-assigned identity.',
      },
      {
        envVarName: 'AZURE_TENANT_ID',
        label: 'Service Principal Tenant ID',
        required: false,
        category: 'credential',
        advanced: true,
        helpText:
          'Service principal authentication only. Provide this together with the client ID and client secret.',
      },
      {
        envVarName: 'AZURE_CLIENT_SECRET',
        label: 'Service Principal Client Secret',
        required: false,
        secret: true,
        category: 'credential',
        advanced: true,
        helpText:
          'Service principal authentication only. Provide this together with the client ID and tenant ID.',
      },
      {
        envVarName: 'AZURE_SANDBOX_SIZE',
        label: 'Sandbox Size',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: {
          type: 'select',
          options: [
            { value: 'XS', label: 'XS — 0.25 vCPU / 0.5 GiB / 5 GiB disk' },
            { value: 'S', label: 'S — 0.5 vCPU / 1 GiB / 10 GiB disk' },
            { value: 'M', label: 'M — 1 vCPU / 2 GiB / 20 GiB disk (default)' },
            { value: 'L', label: 'L — 2 vCPU / 4 GiB / 40 GiB disk' },
            { value: 'XL', label: 'XL — 4 vCPU / 8 GiB / 80 GiB disk' },
          ],
        },
        helpText:
          "Default size for new sandboxes. Nested-Docker tasks always get 8 GiB; CPU is raised automatically when memory exceeds ACA's cores × 2Gi tier cap.",
      },
      {
        envVarName: 'AZURE_SANDBOX_EGRESS_INSPECTION',
        label: 'Egress TLS Inspection',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: {
          type: 'select',
          options: [
            {
              value: 'Partial',
              label: 'Partial — inspect rule-matched only (default)',
            },
            {
              value: 'Full',
              label: 'Full — inspect everything (TLS resign, no non-HTTP)',
            },
            {
              value: 'Legacy',
              label: 'Legacy — inspect all, non-HTTP allowed',
            },
            { value: 'None', label: 'None — no egress rules applied' },
          ],
        },
        helpText:
          'Use Full only when wiring deny-default egress rules or header transforms; it TLS-resigns all traffic and blocks non-HTTP (SSH).',
      },
      {
        envVarName: 'AZURE_SANDBOX_REGISTRY_USERNAME',
        label: 'Worker Registry Username',
        required: false,
        category: 'infrastructure',
        advanced: true,
      },
      {
        envVarName: 'AZURE_SANDBOX_REGISTRY_TOKEN',
        label: 'Worker Registry Token',
        required: false,
        secret: true,
        category: 'infrastructure',
        advanced: true,
      },
    ],
  },
  {
    provider: 'docker',
    label: 'Local Docker',
    comment: 'Run on this host',
    description:
      'Runs each task in a Docker container on the host with bounded stopped-container resume. No credentials needed, but the controller must have access to the Docker socket and tasks share the host with Roomote itself.',
    supportsSnapshots: false,
    fields: [
      {
        envVarName: 'DOCKER_STANDBY_MAX_COUNT',
        label: 'Maximum retained tasks',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: { type: 'number', min: 0, step: 1, placeholder: '10' },
        helpText: 'Defaults to 10. Set to 0 to disable standby retention.',
      },
      {
        envVarName: 'DOCKER_STANDBY_MAX_AGE_HOURS',
        label: 'Retention period (hours)',
        required: false,
        category: 'infrastructure',
        advanced: true,
        input: {
          type: 'number',
          min: 1,
          max: 168,
          step: 1,
          placeholder: '24',
        },
        helpText: 'Defaults to 24 hours.',
      },
    ],
  },
] as const satisfies readonly SetupComputeProviderDescriptor[];

export const COMPUTE_PROVIDER_ENV_VAR_NAMES: ReadonlySet<string> = new Set([
  SHARED_WORKER_IMAGE_ENV_VAR,
  ...(
    SETUP_COMPUTE_PROVIDER_CATALOG as readonly SetupComputeProviderDescriptor[]
  ).flatMap((descriptor) => descriptor.fields.map((field) => field.envVarName)),
]);

export const NON_SECRET_COMPUTE_ENV_VAR_NAMES: readonly string[] = (
  SETUP_COMPUTE_PROVIDER_CATALOG as readonly SetupComputeProviderDescriptor[]
).flatMap((descriptor) =>
  descriptor.fields
    .filter((field) => field.secret !== true)
    .map((field) => field.envVarName),
);

function isSecretSetupComputeField(
  field: Pick<SetupComputeFieldDescriptor, 'secret'>,
): boolean {
  return field.secret === true;
}

const SETUP_PROVISIONABLE_COMPUTE_ENV_VARS: ReadonlySet<string> = new Set([
  'E2B_TEMPLATE_ID',
  'DAYTONA_SNAPSHOT_NAME',
  'BLAXEL_IMAGE',
  'AZURE_SANDBOX_DISK_IMAGE',
]);

export function isAutoProvisionedComputeArtifactField(
  field: Pick<SetupComputeFieldDescriptor, 'envVarName'>,
): boolean {
  return SETUP_PROVISIONABLE_COMPUTE_ENV_VARS.has(field.envVarName);
}

const DEPLOYMENT_MANAGED_COMPUTE_ENV_VARS: ReadonlySet<string> = new Set([
  'ROOMOTE_CLOUD_TOKEN_ID',
  'ROOMOTE_CLOUD_TOKEN_SECRET',
  'ROOMOTE_CLOUD_BACKEND',
  'ROOMOTE_CLOUD_SLUG',
  'ROOMOTE_CLOUD_APP_NAME',
  'ROOMOTE_CLOUD_BROKER_URL',
]);

export function isManagedComputeArtifactField(
  field: Pick<SetupComputeFieldDescriptor, 'envVarName'>,
): boolean {
  return (
    isAutoProvisionedComputeArtifactField(field) ||
    field.envVarName === 'MODAL_BASE_IMAGE_REF' ||
    DEPLOYMENT_MANAGED_COMPUTE_ENV_VARS.has(field.envVarName)
  );
}

export function isComputeOperatorEditableField(
  field: Pick<SetupComputeFieldDescriptor, 'envVarName'>,
): boolean {
  return !isManagedComputeArtifactField(field);
}

const SETUP_COMPUTE_PROVIDER_BY_ID = new Map<
  ComputeProvider,
  SetupComputeProviderDescriptor
>(
  SETUP_COMPUTE_PROVIDER_CATALOG.map((descriptor) => [
    descriptor.provider,
    descriptor,
  ]),
);

const DEFAULT_SETUP_COMPUTE_PROVIDER_DESCRIPTOR: SetupComputeProviderDescriptor =
  SETUP_COMPUTE_PROVIDER_CATALOG.find(
    (descriptor) => descriptor.provider === DEFAULT_SETUP_COMPUTE_PROVIDER_ID,
  )!;

export function getSetupComputeProvider(
  provider: ComputeProvider,
): SetupComputeProviderDescriptor {
  return (
    SETUP_COMPUTE_PROVIDER_BY_ID.get(provider) ??
    DEFAULT_SETUP_COMPUTE_PROVIDER_DESCRIPTOR
  );
}

export function isRequiredComputeField(field: SetupComputeFieldDescriptor) {
  return field.required !== false;
}

export function createEmptyDeploymentComputeConfig(): DeploymentComputeConfig {
  return {
    defaultProvider: null,
    excludedProviders: [],
  };
}

export function normalizeDeploymentComputeConfig(
  value: Partial<DeploymentComputeConfig> | null | undefined,
): DeploymentComputeConfig {
  const defaultProvider = value?.defaultProvider;

  return {
    defaultProvider:
      defaultProvider && isComputeProvider(defaultProvider)
        ? defaultProvider
        : null,
    excludedProviders: Array.from(
      new Set((value?.excludedProviders ?? []).filter(isComputeProvider)),
    ),
  };
}

function isConfiguredEnvValue(
  value: string | null | undefined,
): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export const DEFAULT_WORKER_IMAGE_REPOSITORY = `ghcr.io/${DISTRIBUTION_GITHUB_REPOSITORY.split('/')[0]!.toLowerCase()}/roomote-worker`;

export const DEVELOPMENT_MODAL_BASE_IMAGE_REF = `${DEFAULT_WORKER_IMAGE_REPOSITORY}:develop`;

const ROOMOTE_DEVELOPMENT_WORKER_IMAGE_REF =
  'ROOMOTE_DEVELOPMENT_WORKER_IMAGE_REF';

export function deriveWorkerImageFromReleaseVersion(
  runtimeEnv: Partial<Record<string, string | undefined>>,
): string | null {
  const version = runtimeEnv.RELEASE_VERSION?.trim();

  if (!version || version === 'self-host' || version.startsWith('self-host-')) {
    return null;
  }

  const repository =
    runtimeEnv.ROOMOTE_WORKER_IMAGE_REPO?.trim() ||
    DEFAULT_WORKER_IMAGE_REPOSITORY;

  return `${repository}:${version}`;
}

export function resolveEffectiveDockerWorkerImage(
  runtimeEnv: Partial<Record<string, string | undefined>>,
): string | null {
  const explicit = runtimeEnv.DOCKER_WORKER_IMAGE?.trim();

  if (explicit) {
    return explicit;
  }

  return deriveWorkerImageFromReleaseVersion(runtimeEnv);
}

function isDevelopmentRuntime(
  runtimeEnv: Partial<Record<string, string | undefined>>,
): boolean {
  return (
    runtimeEnv.APP_ENV?.trim() === 'development' ||
    runtimeEnv.NODE_ENV?.trim() === 'development'
  );
}

export function resolveDerivedModalBaseImageRef(
  runtimeEnv: Partial<Record<string, string | undefined>>,
): string | null {
  const derivedFromWorkerImage = deriveModalBaseImageRefDefault(
    resolveEffectiveDockerWorkerImage(runtimeEnv),
  );

  if (derivedFromWorkerImage) {
    return derivedFromWorkerImage;
  }

  if (!isDevelopmentRuntime(runtimeEnv)) {
    return null;
  }

  return (
    runtimeEnv[ROOMOTE_DEVELOPMENT_WORKER_IMAGE_REF]?.trim() ||
    DEVELOPMENT_MODAL_BASE_IMAGE_REF
  );
}

export function resolveEffectiveModalBaseImageRef(
  runtimeEnv: Partial<Record<string, string | undefined>>,
): string | null {
  const explicit = runtimeEnv.MODAL_BASE_IMAGE_REF?.trim();

  if (explicit) {
    return explicit;
  }

  return resolveDerivedModalBaseImageRef(runtimeEnv);
}

export function deriveModalBaseImageRefDefault(
  dockerWorkerImage: string | null | undefined,
): string | null {
  const trimmed = dockerWorkerImage?.trim() ?? '';

  if (!trimmed || !trimmed.includes('/')) {
    return null;
  }

  return trimmed;
}

export function buildSetupComputeStatus(input: {
  runtimeEnv?: Partial<Record<string, string | undefined>> | null;
  persistedEnvVarNames?: Iterable<string>;
  persistedEnvVarValues?: Partial<Record<string, string>>;
  persistedComputeConfig?: Partial<DeploymentComputeConfig> | null;
  selectedProvider?: ComputeProvider | null;
  savedWorkerImage?: string | null;
}): SetupComputeStatus {
  const runtimeEnv = input.runtimeEnv ?? {};
  const persistedEnvVarNameSet = new Set(
    Array.from(input.persistedEnvVarNames ?? []).map((name) => name.trim()),
  );
  const persistedEnvVarValues = input.persistedEnvVarValues ?? {};
  const persistedComputeConfig = normalizeDeploymentComputeConfig(
    input.persistedComputeConfig,
  );

  const runtimeDefaultValue = runtimeEnv.DEFAULT_COMPUTE_PROVIDER?.trim();
  const excludedProviders = parseExcludedComputeProviders(
    runtimeEnv.EXCLUDED_COMPUTE_PROVIDERS,
  );
  for (const provider of persistedComputeConfig.excludedProviders) {
    excludedProviders.add(provider);
  }
  const runtimeDefaultProvider =
    runtimeDefaultValue &&
    isComputeProvider(runtimeDefaultValue) &&
    !excludedProviders.has(runtimeDefaultValue)
      ? runtimeDefaultValue
      : null;

  const hostedWorkerImageRef = resolveDerivedModalBaseImageRef(runtimeEnv);
  const derivedModalBaseImageRef = hostedWorkerImageRef;

  const workerImage: SetupComputeWorkerImageStatus = {
    envVarName: SHARED_WORKER_IMAGE_ENV_VAR,
    label: 'Worker image',
    runtimeSatisfied: isConfiguredEnvValue(runtimeEnv.DOCKER_WORKER_IMAGE),
    savedSatisfied: false,
    hostedImageRef: hostedWorkerImageRef,
    hostedReady: hostedWorkerImageRef !== null,
  };

  const providers = SETUP_COMPUTE_PROVIDER_CATALOG.map((descriptor) => {
    const fields: SetupComputeFieldStatus[] = (
      descriptor.fields as readonly SetupComputeFieldDescriptor[]
    ).map((field) => {
      const runtimeValue = runtimeEnv[field.envVarName]?.trim() || null;
      const persistedValue =
        persistedEnvVarValues[field.envVarName]?.trim() || null;
      const savedValue = isSecretSetupComputeField(field)
        ? null
        : (runtimeValue ?? persistedValue);

      return {
        ...field,
        runtimeSatisfied: isConfiguredEnvValue(runtimeEnv[field.envVarName]),
        savedSatisfied: persistedEnvVarNameSet.has(field.envVarName),
        savedValue,
        defaultSatisfied:
          field.envVarName === 'MODAL_BASE_IMAGE_REF' &&
          derivedModalBaseImageRef !== null,
        setupProvisionable:
          SETUP_PROVISIONABLE_COMPUTE_ENV_VARS.has(field.envVarName) &&
          derivedModalBaseImageRef !== null,
      };
    });

    const requiredFields = fields.filter(isRequiredComputeField);
    const runtimeConfigSatisfied = requiredFields.every(
      (field) => field.runtimeSatisfied,
    );
    const savedConfigSatisfied = requiredFields.every(
      (field) => field.savedSatisfied,
    );
    const configSatisfied = requiredFields.every(
      (field) =>
        field.runtimeSatisfied ||
        field.savedSatisfied ||
        field.defaultSatisfied,
    );
    const infrastructureSatisfied = requiredFields
      .filter((field) => isComputeInfrastructureField(field))
      .every(
        (field) =>
          field.runtimeSatisfied ||
          field.savedSatisfied ||
          field.defaultSatisfied ||
          field.setupProvisionable,
      );

    return {
      ...descriptor,
      fields,
      runtimeConfigSatisfied,
      savedConfigSatisfied,
      configSatisfied,
      infrastructureSatisfied,
    };
  });

  const selectedProvider =
    input.selectedProvider && !excludedProviders.has(input.selectedProvider)
      ? input.selectedProvider
      : persistedComputeConfig.defaultProvider &&
          !excludedProviders.has(persistedComputeConfig.defaultProvider)
        ? persistedComputeConfig.defaultProvider
        : null;
  const providerReadiness = providers.map((provider) => ({
    provider: provider.provider,
    configSatisfied: provider.configSatisfied,
  }));
  const configuredCloudReady = providers.some(
    (provider) =>
      provider.provider !== DEFAULT_SETUP_COMPUTE_PROVIDER_ID &&
      provider.configSatisfied &&
      !excludedProviders.has(provider.provider),
  );
  const effectiveRuntimeDefaultProvider =
    runtimeDefaultProvider === DEFAULT_SETUP_COMPUTE_PROVIDER_ID &&
    configuredCloudReady
      ? null
      : runtimeDefaultProvider;
  const preselectedProvider =
    selectedProvider ??
    effectiveRuntimeDefaultProvider ??
    getDefaultAvailableComputeProvider(excludedProviders, providerReadiness);

  const selectedProviderStatus = selectedProvider
    ? providers.find((candidate) => candidate.provider === selectedProvider)
    : null;
  const setupSatisfiedByRuntimeEnv = providers.some(
    (provider) =>
      provider.provider !== DEFAULT_SETUP_COMPUTE_PROVIDER_ID &&
      provider.fields
        .filter(isRequiredComputeField)
        .every((field) => field.runtimeSatisfied || field.defaultSatisfied),
  );
  const setupSatisfied =
    setupSatisfiedByRuntimeEnv ||
    (selectedProvider !== null &&
      (selectedProviderStatus?.configSatisfied ?? false));

  return {
    selectedProvider,
    preselectedProvider,
    runtimeDefaultProvider,
    persistedDefaultProvider:
      persistedComputeConfig.defaultProvider &&
      !excludedProviders.has(persistedComputeConfig.defaultProvider)
        ? persistedComputeConfig.defaultProvider
        : null,
    providers,
    workerImage,
    setupSatisfied,
    excludedProviders: Array.from(excludedProviders),
    setupSatisfiedByRuntimeEnv,
  };
}
