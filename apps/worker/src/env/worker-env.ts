import * as os from 'node:os';

import { configureAuthClientEnv } from '@roomote/auth/client';
import {
  DEFAULT_MODEL_PROVIDER_ENV_KEYS,
  isCredentialEgressWorkloadEnvKey,
  parseModelProviderEnvKeys,
  SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
  CREDENTIAL_EGRESS_SERVICE_TOKEN_ENV_PREFIX,
  CREDENTIAL_EGRESS_WORKLOAD_ENV,
  type CredentialEgressWorkloadServiceManifestEntry,
  TASK_MODEL_ROLE_DESCRIPTORS,
  TASK_MODEL_ROLES,
} from '@roomote/types';

interface WorkerCredentialEgressConfig {
  baseUrl: string;
  services: CredentialEgressWorkloadServiceManifestEntry[];
  tokens: Record<string, string>;
}

interface WorkerConfig {
  authToken: string;
  trpcUrl: string;
  roomoteAppUrl: string;
  jobAuthPublicKey?: string;
  previewProxyBaseUrl?: string;
  previewProxySubdomainSuffix?: string;
  previewAuthPublicKey?: string;
  previewAuthCookieName?: string;
  appEnv?: string;
  sandboxOpenRouterApiKey?: string;
  credentialEgress?: WorkerCredentialEgressConfig;
  credentialEgressBootstrapRequired?: boolean;
  credentialEgressBootstrapNonce?: string;
}

const PRESET_SYSTEM_ENV: Record<string, string> = {
  SKIP_ENV_VALIDATION: '1',
  DONT_PROMPT_WSL_INSTALL: '1',
};

const SYSTEM_KEYS = [
  'HOME',
  'PATH',
  'LC_ALL',
  'LANG',
  'PNPM_HOME',
  'NODE_ENV',
  'COREPACK_ENABLE_DOWNLOAD_PROMPT',
  'DOCKER_HOST',
];

const WORKER_INTERNAL_CONFIG_KEYS = ['R_APP_ENV', 'APP_ENV', 'ROOMOTE_APP_ENV'];
const BLOCKED_USER_FACING_ENV_KEYS = new Set([
  'AUTH_TOKEN',
  'TRPC_URL',
  'R_APP_URL',
  'ROOMOTE_APP_URL',
  'JOB_AUTH_PRIVATE_KEY',
  'JOB_AUTH_PUBLIC_KEY',
  'PREVIEW_AUTH_PUBLIC_KEY',
  'PREVIEW_AUTH_COOKIE_NAME',
  'PREVIEW_PROXY_BASE_URL',
  'PREVIEW_PROXY_SUBDOMAIN_SUFFIX',
  SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
]);
const MODEL_RUNTIME_ENV_KEYS = [
  ...TASK_MODEL_ROLES.flatMap((role) => {
    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    return [
      descriptor.modelEnvVar,
      descriptor.reasoningEnvVar,
      descriptor.fallbackModelEnvVar,
      descriptor.fallbackReasoningEnvVar,
      descriptor.fallbackChainEnvVar,
    ];
  }),
  'R_MODEL_ENV_KEYS',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_COMMAND',
] as const;
function buildLauncherOpenCodeEnv(
  processEnv: NodeJS.ProcessEnv,
): Record<string, string> {
  const env: Record<string, string> = {};

  for (const key of MODEL_RUNTIME_ENV_KEYS) {
    const value = processEnv[key]?.trim();

    if (value) {
      env[key] = value;
    }
  }

  const providerKeys = new Set([
    ...DEFAULT_MODEL_PROVIDER_ENV_KEYS,
    ...parseModelProviderEnvKeys(processEnv.R_MODEL_ENV_KEYS),
  ]);

  for (const key of providerKeys) {
    if (BLOCKED_USER_FACING_ENV_KEYS.has(key)) {
      continue;
    }

    const value = processEnv[key];

    if (value !== undefined) {
      env[key] = value;
    }
  }

  return env;
}

export class WorkerEnv {
  private systemBase: Record<string, string>;

  private workerConfig: WorkerConfig;

  private serviceEnv: Record<string, string> = {};

  private runtimeEnv: Record<string, string> = {};

  private launcherOpenCodeEnv: Record<string, string>;

  private userEnv: Record<string, string> = {};

  constructor({
    systemBase,
    workerConfig,
    launcherOpenCodeEnv = {},
  }: {
    systemBase: Record<string, string>;
    workerConfig: WorkerConfig;
    launcherOpenCodeEnv?: Record<string, string>;
  }) {
    this.systemBase = { ...systemBase, ...PRESET_SYSTEM_ENV };
    this.workerConfig = { ...workerConfig };
    this.launcherOpenCodeEnv = { ...launcherOpenCodeEnv };
  }

  static fromProcessEnv(processEnv: NodeJS.ProcessEnv): WorkerEnv {
    const home = processEnv.HOME || os.homedir();
    const miseDataDir = processEnv.MISE_DATA_DIR || `${home}/.local/share/mise`;

    const systemBase: Record<string, string> = { ...PRESET_SYSTEM_ENV };

    for (const key of SYSTEM_KEYS) {
      if (processEnv[key]) {
        systemBase[key] = processEnv[key]!;
      }
    }

    for (const [key, value] of Object.entries(processEnv)) {
      if (key.startsWith('MISE_') && value) {
        systemBase[key] = value;
      }
    }

    if (systemBase.PATH && !systemBase.PATH.includes(`${miseDataDir}/shims`)) {
      systemBase.PATH = [
        `${home}/.local/bin`,
        `${miseDataDir}/shims`,
        systemBase.PATH,
      ]
        .filter(Boolean)
        .join(':');
    }

    const requiredVars = ['AUTH_TOKEN', 'TRPC_URL', 'R_APP_URL'] as const;

    for (const key of requiredVars) {
      if (!processEnv[key]) {
        throw new Error(`${key} is not set`);
      }
    }

    const workerConfig: WorkerConfig = {
      credentialEgressBootstrapRequired:
        processEnv[CREDENTIAL_EGRESS_WORKLOAD_ENV.BOOTSTRAP_REQUIRED] === '1',
      credentialEgressBootstrapNonce:
        processEnv[CREDENTIAL_EGRESS_WORKLOAD_ENV.BOOTSTRAP_NONCE],
      authToken: processEnv.AUTH_TOKEN!,
      trpcUrl: processEnv.TRPC_URL!,
      jobAuthPublicKey: processEnv.JOB_AUTH_PUBLIC_KEY,
      previewProxyBaseUrl: processEnv.PREVIEW_PROXY_BASE_URL,
      previewProxySubdomainSuffix: processEnv.PREVIEW_PROXY_SUBDOMAIN_SUFFIX,
      previewAuthPublicKey: processEnv.PREVIEW_AUTH_PUBLIC_KEY,
      previewAuthCookieName: processEnv.PREVIEW_AUTH_COOKIE_NAME,
      roomoteAppUrl: processEnv.R_APP_URL!,
      appEnv: processEnv.R_APP_ENV ?? processEnv.APP_ENV,
      sandboxOpenRouterApiKey:
        processEnv[SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME],
      credentialEgress: captureCredentialEgressConfig(processEnv),
    };

    const env = new WorkerEnv({
      systemBase,
      workerConfig,
      launcherOpenCodeEnv: buildLauncherOpenCodeEnv(processEnv),
    });

    const workerSecretKeys = [
      'JOB_AUTH_PRIVATE_KEY',
      'PREVIEW_AUTH_PUBLIC_KEY',
      'PREVIEW_AUTH_COOKIE_NAME',
      'JOB_AUTH_PUBLIC_KEY',
      'PREVIEW_PROXY_BASE_URL',
      'PREVIEW_PROXY_SUBDOMAIN_SUFFIX',
      SANDBOX_OPENROUTER_API_KEY_ENV_VAR_NAME,
    ];

    for (const key of workerSecretKeys) {
      delete processEnv[key];
    }

    for (const key of WORKER_INTERNAL_CONFIG_KEYS) {
      delete processEnv[key];
    }

    for (const key of Object.keys(processEnv)) {
      if (isCredentialEgressWorkloadEnvKey(key)) {
        delete processEnv[key];
      }
    }

    configureAuthClientEnv({
      nodeEnv: processEnv.NODE_ENV,
      jobAuthPublicKey: env.jobAuthPublicKey,
      previewAuthPublicKey: env.previewAuthPublicKey,
    });

    return env;
  }

  refreshSystemEnv(processEnv: NodeJS.ProcessEnv): void {
    for (const key of SYSTEM_KEYS) {
      if (processEnv[key]) {
        this.systemBase[key] = processEnv[key]!;
      }
    }

    for (const [key, value] of Object.entries(processEnv)) {
      if (key.startsWith('MISE_') && value) {
        this.systemBase[key] = value;
      }
    }
  }

  buildSetupEnv(): Record<string, string> {
    return {
      ...this.systemBase,
    };
  }

  buildServiceInstallEnv(): Record<string, string> {
    return {
      ...this.systemBase,
    };
  }

  buildUserFacingEnv(): Record<string, string> {
    return {
      ...this.systemBase,
      ...this.serviceEnv,
      ...this.runtimeEnv,
      ...this.userEnv,
    };
  }

  buildOpenCodeHarnessEnv(): Record<string, string> {
    return { ...this.launcherOpenCodeEnv };
  }

  addServiceEnv(vars: Record<string, string>): void {
    Object.assign(this.serviceEnv, vars);
  }

  addUserEnv(vars: Record<string, string | undefined>): void {
    for (const [key, value] of Object.entries(vars)) {
      if (value !== undefined) {
        this.userEnv[key] = value;
      }
    }
  }

  setUserEnv(vars: Record<string, string | undefined>): void {
    this.userEnv = {};
    this.addUserEnv(vars);
  }

  setRuntimeEnv(vars: Record<string, string | undefined>): void {
    this.runtimeEnv = {};
    for (const [key, value] of Object.entries(vars)) {
      if (value !== undefined) {
        this.runtimeEnv[key] = value;
      }
    }
  }

  getRuntimeEnv(): Record<string, string> {
    return { ...this.runtimeEnv };
  }

  getUserEnv(): Record<string, string> {
    return { ...this.userEnv };
  }

  setSystemBase(key: string, value: string): void {
    this.systemBase[key] = value;
  }

  get previewProxyBaseUrl(): string | undefined {
    return this.workerConfig.previewProxyBaseUrl;
  }

  get jobAuthPublicKey(): string | undefined {
    return this.workerConfig.jobAuthPublicKey;
  }

  get previewProxySubdomainSuffix(): string | undefined {
    return this.workerConfig.previewProxySubdomainSuffix;
  }

  get previewAuthPublicKey(): string | undefined {
    return this.workerConfig.previewAuthPublicKey;
  }

  get previewAuthCookieName(): string | undefined {
    return this.workerConfig.previewAuthCookieName;
  }

  get roomoteAppUrl(): string {
    return this.workerConfig.roomoteAppUrl;
  }

  get trpcUrl(): string {
    return this.workerConfig.trpcUrl;
  }

  get authToken(): string {
    return this.workerConfig.authToken;
  }

  get appEnv(): string | undefined {
    return this.workerConfig.appEnv;
  }

  get sandboxOpenRouterApiKey(): string | undefined {
    return this.workerConfig.sandboxOpenRouterApiKey;
  }

  get credentialEgressServices(): CredentialEgressWorkloadServiceManifestEntry[] {
    return [...(this.workerConfig.credentialEgress?.services ?? [])];
  }

  get credentialEgressBootstrapRequired(): boolean {
    return this.workerConfig.credentialEgressBootstrapRequired === true;
  }

  get credentialEgressMode(): 'api_proxy' | undefined {
    return this.workerConfig.credentialEgress ? 'api_proxy' : undefined;
  }

  get credentialEgressBootstrapNonce(): string {
    if (!this.workerConfig.credentialEgressBootstrapNonce)
      throw new Error('Credential egress bootstrap identity missing');
    return this.workerConfig.credentialEgressBootstrapNonce;
  }

  acceptCredentialEgressDelivery(environment: Record<string, string>): void {
    const config = captureCredentialEgressConfig(environment);
    if (!config)
      throw new Error('Credential egress client configuration unavailable');
    this.workerConfig.credentialEgress = config;
  }

  buildCredentialEgressClientEnv(): Record<string, string> {
    const config = this.workerConfig.credentialEgress;
    if (!config) {
      return {};
    }
    return {
      [CREDENTIAL_EGRESS_WORKLOAD_ENV.BASE_URL]: config.baseUrl,
      ...config.tokens,
      [CREDENTIAL_EGRESS_WORKLOAD_ENV.SERVICES]: JSON.stringify(
        config.services,
      ),
    };
  }
}

function captureCredentialEgressConfig(
  processEnv: NodeJS.ProcessEnv,
): WorkerCredentialEgressConfig | undefined {
  const baseUrl = processEnv[CREDENTIAL_EGRESS_WORKLOAD_ENV.BASE_URL]?.trim();
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) {
    return undefined;
  }

  const tokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(processEnv)) {
    if (!key.startsWith(CREDENTIAL_EGRESS_SERVICE_TOKEN_ENV_PREFIX)) continue;
    if (typeof value === 'string' && /^rses_[A-Za-z0-9_-]+$/.test(value)) {
      tokens[key] = value;
    }
  }

  let services: CredentialEgressWorkloadServiceManifestEntry[] = [];
  const manifest = processEnv[CREDENTIAL_EGRESS_WORKLOAD_ENV.SERVICES];
  if (manifest) {
    try {
      const parsed: unknown = JSON.parse(manifest);
      if (Array.isArray(parsed)) {
        services = parsed as CredentialEgressWorkloadServiceManifestEntry[];
      }
    } catch {
      // A malformed manifest only loses the nonsecret listing.
    }
  }

  return { baseUrl, services, tokens };
}
