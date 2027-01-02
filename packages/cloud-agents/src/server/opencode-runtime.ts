import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  asRecord,
  CHATGPT_GATEWAY_PROVIDER_ID,
  buildInferenceGatewayOpenCodeBaseUrl,
  getInferenceGatewayProvider,
  collectOpenRouterVariantModelAlias,
  CHATGPT_FAST_MODE_ENV_VAR_NAME,
  DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES,
  isTaskModelIdDisabled,
  mergeAmazonBedrockProviderConfig,
  mergeBedrockMantleOpenAiProviderConfig,
  mergeBedrockMantleProviderConfig,
  mergeCatalogProviderCredentialConfig,
  mergeKimiForCodingProviderConfig,
  mergeCuratedOpenCodeModelConfig,
  mergeOpenAiCompatibleProviderConfig,
  mergeOpenCodeModelReasoningOptions,
  mergeOpenCodeChatGptFastModeOptions,
  mergeOpenRouterVariantAliasModels,
  normalizeOptionalReasoningEffort,
  SETTINGS_ONLY_MODEL_PROVIDER_ENV_VAR_NAMES,
  TASK_MODEL_ROLE_DESCRIPTORS,
  type TaskModelRole,
  stripOpenCodeModelReasoningOptions,
  toBedrockMantleRuntimeModelId,
  type OpenRouterVariantModelAlias,
  type ReasoningEffort,
} from '@roomote/types';

import {
  createRoomoteAdvisorAgentPrompt,
  createRoomoteJudgeAgentPrompt,
  ROOMOTE_OPENCODE_ADVISOR_AGENT_DESCRIPTION,
  ROOMOTE_OPENCODE_ADVISOR_AGENT_NAME,
  ROOMOTE_OPENCODE_JUDGE_AGENT_DESCRIPTION,
  ROOMOTE_OPENCODE_JUDGE_AGENT_NAME,
} from '../opencode-prompt-subagents';
import { OPENCODE_IDENTITY_PLUGIN_SCRIPT } from '../opencode-identity-plugin';
import {
  buildFastAgentSubagentToolFilter,
  FAST_AGENT_SUBAGENT_TOOL_FILTER,
} from './fast-agent/fast-agent-tool-policy';
import { scrubOpenCodeHelperEnv } from './opencode-helper-env';
import { sweepOpenCodeExtractedNativeLibraries } from './opencode-native-lib-sweep';
import { seedOpenCodePluginDependenciesForEnv } from './opencode-plugin-seed';

const ESCAPE_CHARACTER = String.fromCharCode(27);
const BELL_CHARACTER = String.fromCharCode(7);
const ANSI_CSI_PATTERN = new RegExp(
  `${ESCAPE_CHARACTER}\\[[0-?]*[ -/]*[@-~]`,
  'gu',
);
const ANSI_OSC_PATTERN = new RegExp(
  `${ESCAPE_CHARACTER}\\][^${BELL_CHARACTER}]*(?:${BELL_CHARACTER}|${ESCAPE_CHARACTER}\\\\)`,
  'gu',
);

export const DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS = 30_000;
const DEFAULT_OPENCODE_SDK_SERVER_IDLE_TTL_MS = 10 * 60_000;
const OPENCODE_SDK_SERVER_HOSTNAME = '127.0.0.1';
const OPENCODE_SDK_SERVER_READY_POLL_INTERVAL_MS = 100;
const OPENCODE_SDK_SERVER_READY_FETCH_TIMEOUT_MS = 1_000;

const NON_TASK_OPENCODE_MODEL_ROLES = [
  'coding',
  'helper',
  'vision',
  'audioVideo',
] as const satisfies readonly TaskModelRole[];

function buildModelBackedOpenCodeConfigContent(
  env: NodeJS.ProcessEnv = process.env,
  options: NonTaskOpenCodeRuntimeOptions = {},
): string | undefined {
  const rawModel = env.R_MODEL?.trim();

  if (!rawModel || isTaskModelIdDisabled(rawModel)) {
    return undefined;
  }

  const variantAliases = new Map<string, OpenRouterVariantModelAlias>();
  const roleConfig = Object.fromEntries(
    NON_TASK_OPENCODE_MODEL_ROLES.map((role) => {
      const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
      const rawRoleModel = env[descriptor.modelEnvVar]?.trim();
      return [
        role,
        {
          model:
            rawRoleModel && !isTaskModelIdDisabled(rawRoleModel)
              ? collectOpenRouterVariantModelAlias(
                  variantAliases,
                  toBedrockMantleRuntimeModelId(rawRoleModel),
                )
              : undefined,
          reasoningEffort: normalizeOptionalReasoningEffort(
            env[descriptor.reasoningEnvVar]?.trim(),
          ),
        },
      ];
    }),
  ) as Record<
    (typeof NON_TASK_OPENCODE_MODEL_ROLES)[number],
    {
      model: string | undefined;
      reasoningEffort: ReasoningEffort | null;
    }
  >;
  const {
    coding: { reasoningEffort: modelReasoningEffort },
    helper: { model: smallModel, reasoningEffort: smallModelReasoningEffort },
    vision: { model: visionModel, reasoningEffort: visionModelReasoningEffort },
    audioVideo: {
      model: audioVideoModel,
      reasoningEffort: audioVideoModelReasoningEffort,
    },
  } = roleConfig;
  const model = roleConfig.coding.model!;

  let providerReasoningConfig: Record<string, unknown> = {};

  if (modelReasoningEffort) {
    providerReasoningConfig = mergeOpenCodeModelReasoningOptions(
      providerReasoningConfig,
      model,
      modelReasoningEffort,
    );
  }

  if (smallModel && smallModelReasoningEffort && smallModel !== model) {
    providerReasoningConfig = mergeOpenCodeModelReasoningOptions(
      providerReasoningConfig,
      smallModel,
      smallModelReasoningEffort,
    );
  }

  if (
    visionModel &&
    visionModelReasoningEffort &&
    visionModel !== model &&
    visionModel !== smallModel
  ) {
    providerReasoningConfig = mergeOpenCodeModelReasoningOptions(
      providerReasoningConfig,
      visionModel,
      visionModelReasoningEffort,
    );
  }

  if (
    audioVideoModel &&
    audioVideoModelReasoningEffort &&
    audioVideoModel !== model &&
    audioVideoModel !== smallModel &&
    audioVideoModel !== visionModel
  ) {
    providerReasoningConfig = mergeOpenCodeModelReasoningOptions(
      providerReasoningConfig,
      audioVideoModel,
      audioVideoModelReasoningEffort,
    );
  }

  if (options.reasoningOverride) {
    const overrideModel = collectOpenRouterVariantModelAlias(
      variantAliases,
      toBedrockMantleRuntimeModelId(options.reasoningOverride.model),
    );
    providerReasoningConfig = mergeOpenCodeModelReasoningOptions(
      providerReasoningConfig,
      overrideModel,
      options.reasoningOverride.effort,
      { overrideExisting: true },
    );
  }

  const configuredModelIds = NON_TASK_OPENCODE_MODEL_ROLES.map(
    (role) => roleConfig[role].model,
  );
  const providerModelConfig = mergeCuratedOpenCodeModelConfig(
    env[CHATGPT_FAST_MODE_ENV_VAR_NAME]?.trim() === '1'
      ? mergeOpenCodeChatGptFastModeOptions(
          providerReasoningConfig,
          configuredModelIds,
        )
      : providerReasoningConfig,
    configuredModelIds,
  );
  const providerConfig = mergeAmazonBedrockProviderConfig(
    mergeBedrockMantleProviderConfig(
      mergeBedrockMantleOpenAiProviderConfig(
        mergeOpenAiCompatibleProviderConfig(
          mergeKimiForCodingProviderConfig(
            mergeCatalogProviderCredentialConfig(
              mergeOpenRouterVariantAliasModels(
                providerModelConfig,
                variantAliases,
              ),
              env,
              configuredModelIds,
            ),
            configuredModelIds,
          ),
          env,
          configuredModelIds,
          visionModel,
          {},
          {},
          {
            assumeImageSupport: options.promptOnlySubagents,
            audioVideoModel,
          },
        ),
        env,
        configuredModelIds,
      ),
      env,
      configuredModelIds,
    ),
    env,
    configuredModelIds,
  );

  return JSON.stringify({
    model,
    small_model: smallModel || model,
    ...(Object.keys(providerConfig).length > 0
      ? { provider: providerConfig }
      : {}),
  });
}

export const NON_TASK_TOOL_PERMISSION_DENIALS = {
  read: 'deny',
  edit: 'deny',
  glob: 'deny',
  grep: 'deny',
  list: 'deny',
  bash: 'deny',
  task: 'deny',
  external_directory: 'deny',
  todowrite: 'deny',
  question: 'deny',
  webfetch: 'deny',
  websearch: 'deny',
  lsp: 'deny',
  skill: 'deny',
} as const;

const PROMPT_ONLY_SUBAGENTS = {
  [ROOMOTE_OPENCODE_ADVISOR_AGENT_NAME]: {
    description: ROOMOTE_OPENCODE_ADVISOR_AGENT_DESCRIPTION,
    mode: 'subagent',
    prompt: createRoomoteAdvisorAgentPrompt({ contextOnly: true }),
    permission: NON_TASK_TOOL_PERMISSION_DENIALS,
    tools: FAST_AGENT_SUBAGENT_TOOL_FILTER,
  },
  [ROOMOTE_OPENCODE_JUDGE_AGENT_NAME]: {
    description: ROOMOTE_OPENCODE_JUDGE_AGENT_DESCRIPTION,
    mode: 'subagent',
    prompt: createRoomoteJudgeAgentPrompt({ contextOnly: true }),
    permission: NON_TASK_TOOL_PERMISSION_DENIALS,
    tools: FAST_AGENT_SUBAGENT_TOOL_FILTER,
  },
} as const;

function buildPromptOnlySubagents() {
  const tools = buildFastAgentSubagentToolFilter();
  if (tools === FAST_AGENT_SUBAGENT_TOOL_FILTER) return PROMPT_ONLY_SUBAGENTS;
  return {
    [ROOMOTE_OPENCODE_ADVISOR_AGENT_NAME]: {
      ...PROMPT_ONLY_SUBAGENTS[ROOMOTE_OPENCODE_ADVISOR_AGENT_NAME],
      tools,
    },
    [ROOMOTE_OPENCODE_JUDGE_AGENT_NAME]: {
      ...PROMPT_ONLY_SUBAGENTS[ROOMOTE_OPENCODE_JUDGE_AGENT_NAME],
      tools,
    },
  } as const;
}

type NonTaskOpenCodeRuntimeOptions = {
  preserveReasoning?: boolean;
  promptOnlySubagents?: boolean;
  reasoningOverride?: { model: string; effort: ReasoningEffort };
};

let openCodeIdentityPluginUrl: string | undefined;

function getOpenCodeIdentityPluginUrl(): string {
  if (openCodeIdentityPluginUrl) {
    return openCodeIdentityPluginUrl;
  }

  const directory = mkdtempSync(join(tmpdir(), 'roomote-opencode-identity-'));
  const pluginPath = join(directory, 'roomote-identity.mjs');
  writeFileSync(pluginPath, OPENCODE_IDENTITY_PLUGIN_SCRIPT, {
    encoding: 'utf8',
    mode: 0o600,
  });
  openCodeIdentityPluginUrl = pathToFileURL(pluginPath).href;
  return openCodeIdentityPluginUrl;
}

function buildRestrictedNonTaskConfig(
  options: NonTaskOpenCodeRuntimeOptions,
): Record<string, unknown> {
  if (!options.promptOnlySubagents) {
    return { permission: NON_TASK_TOOL_PERMISSION_DENIALS };
  }

  return {
    subagent_depth: 2,
    agent: buildPromptOnlySubagents(),
    plugin: [getOpenCodeIdentityPluginUrl()],
    permission: { ...NON_TASK_TOOL_PERMISSION_DENIALS, task: 'allow' },
  };
}

const NON_TASK_CONFIG_ALLOWED_KEYS = [
  'model',
  'small_model',
  'provider',
  'disabled_providers',
  'enabled_providers',
] as const;

function toRestrictedNonTaskConfigContent(
  configContent: string | undefined,
  options: NonTaskOpenCodeRuntimeOptions = {},
): string {
  const restrictedRuntimeConfig = buildRestrictedNonTaskConfig(options);
  const permissionOnly = JSON.stringify(restrictedRuntimeConfig);

  if (!configContent?.trim()) {
    return permissionOnly;
  }

  try {
    const parsed: unknown = JSON.parse(configContent);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return permissionOnly;
    }

    const config = parsed as Record<string, unknown>;
    const restricted: Record<string, unknown> = {};

    for (const key of NON_TASK_CONFIG_ALLOWED_KEYS) {
      if (config[key] !== undefined) {
        restricted[key] = config[key];
      }
    }

    if (
      !options.preserveReasoning &&
      restricted.provider &&
      typeof restricted.provider === 'object' &&
      !Array.isArray(restricted.provider)
    ) {
      const strippedProvider = stripOpenCodeModelReasoningOptions(
        restricted.provider as Record<string, unknown>,
      );

      if (Object.keys(strippedProvider).length > 0) {
        restricted.provider = strippedProvider;
      } else {
        delete restricted.provider;
      }
    }

    Object.assign(restricted, restrictedRuntimeConfig);

    return JSON.stringify(restricted);
  } catch {
    return permissionOnly;
  }
}

function mergeBedrockRegistrationsIntoConfigContent(
  configContent: string,
  env: NodeJS.ProcessEnv,
): string {
  const roleModelIds = NON_TASK_OPENCODE_MODEL_ROLES.map(
    (role) => env[TASK_MODEL_ROLE_DESCRIPTORS[role].modelEnvVar],
  )
    .map((modelId) => modelId?.trim())
    .filter(
      (modelId): modelId is string =>
        Boolean(modelId) && !isTaskModelIdDisabled(modelId!),
    )
    .map(toBedrockMantleRuntimeModelId);

  if (roleModelIds.length === 0) {
    return configContent;
  }

  try {
    const parsed: unknown = JSON.parse(configContent);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return configContent;
    }

    const config = parsed as Record<string, unknown>;
    const existingProvider =
      config.provider &&
      typeof config.provider === 'object' &&
      !Array.isArray(config.provider)
        ? (config.provider as Record<string, unknown>)
        : {};
    const provider = mergeAmazonBedrockProviderConfig(
      mergeBedrockMantleProviderConfig(
        mergeBedrockMantleOpenAiProviderConfig(
          mergeKimiForCodingProviderConfig(
            mergeCatalogProviderCredentialConfig(
              mergeCuratedOpenCodeModelConfig(existingProvider, roleModelIds),
              env,
              roleModelIds,
            ),
            roleModelIds,
          ),
          env,
          roleModelIds,
        ),
        env,
        roleModelIds,
      ),
      env,
      roleModelIds,
    );

    if (Object.keys(provider).length === 0) {
      return configContent;
    }

    return JSON.stringify({ ...config, provider });
  } catch {
    return configContent;
  }
}

function mergeReasoningIntoConfigContent(
  configContent: string,
  env: NodeJS.ProcessEnv,
  reasoningOverride?: { model: string; effort: ReasoningEffort },
): string {
  const roleModels = NON_TASK_OPENCODE_MODEL_ROLES.map((role) => {
    const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
    return [
      env[descriptor.modelEnvVar]?.trim(),
      env[descriptor.reasoningEnvVar]?.trim(),
    ] as const;
  });
  if (
    !reasoningOverride &&
    !roleModels.some(
      ([model, effort]) =>
        model &&
        normalizeOptionalReasoningEffort(effort) &&
        !isTaskModelIdDisabled(model),
    )
  ) {
    return configContent;
  }

  try {
    const parsed: unknown = JSON.parse(configContent);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return configContent;
    }

    const config = parsed as Record<string, unknown>;
    const existingProvider =
      config.provider &&
      typeof config.provider === 'object' &&
      !Array.isArray(config.provider)
        ? (config.provider as Record<string, unknown>)
        : {};
    const variantAliases = new Map<string, OpenRouterVariantModelAlias>();
    let provider = existingProvider;
    for (const [rawModel, rawEffort] of roleModels) {
      const reasoningEffort = normalizeOptionalReasoningEffort(rawEffort);
      if (!rawModel || !reasoningEffort || isTaskModelIdDisabled(rawModel)) {
        continue;
      }
      const model = collectOpenRouterVariantModelAlias(
        variantAliases,
        toBedrockMantleRuntimeModelId(rawModel),
      );
      provider = mergeOpenCodeModelReasoningOptions(
        provider,
        model,
        reasoningEffort,
      );
    }
    if (reasoningOverride) {
      const overrideModel = collectOpenRouterVariantModelAlias(
        variantAliases,
        toBedrockMantleRuntimeModelId(reasoningOverride.model),
      );
      provider = mergeOpenCodeModelReasoningOptions(
        provider,
        overrideModel,
        reasoningOverride.effort,
        { overrideExisting: true },
      );
    }
    provider = mergeOpenRouterVariantAliasModels(provider, variantAliases);

    return JSON.stringify({ ...config, provider });
  } catch {
    return configContent;
  }
}

export function buildOpenCodeCliEnv(
  extraEnv?: Partial<Record<string, string | undefined>>,
  options: NonTaskOpenCodeRuntimeOptions = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...extraEnv,
    NO_COLOR: process.env.NO_COLOR ?? '1',
  };

  for (const [envVarName, value] of Object.entries(extraEnv ?? {})) {
    if (value === undefined) {
      delete env[envVarName];
    }
  }

  for (const envVarName of SETTINGS_ONLY_MODEL_PROVIDER_ENV_VAR_NAMES) {
    if (extraEnv?.[envVarName] === undefined) {
      delete env[envVarName];
    }
  }

  for (const role of NON_TASK_OPENCODE_MODEL_ROLES) {
    const modelEnvVarName = TASK_MODEL_ROLE_DESCRIPTORS[role].modelEnvVar;
    const modelId = env[modelEnvVarName]?.trim();

    if (modelId && isTaskModelIdDisabled(modelId)) {
      delete env[modelEnvVarName];
    }
  }

  if (!env.OPENCODE_CONFIG_CONTENT) {
    const modelBackedConfigContent = buildModelBackedOpenCodeConfigContent(
      env,
      options,
    );

    if (modelBackedConfigContent) {
      env.OPENCODE_CONFIG_CONTENT = modelBackedConfigContent;
    }
  } else {
    env.OPENCODE_CONFIG_CONTENT = mergeBedrockRegistrationsIntoConfigContent(
      env.OPENCODE_CONFIG_CONTENT,
      env,
    );

    if (options.preserveReasoning) {
      env.OPENCODE_CONFIG_CONTENT = mergeReasoningIntoConfigContent(
        env.OPENCODE_CONFIG_CONTENT,
        env,
        options.reasoningOverride,
      );
    }
  }

  env.OPENCODE_CONFIG_CONTENT = toRestrictedNonTaskConfigContent(
    env.OPENCODE_CONFIG_CONTENT,
    options,
  );

  if (
    extraEnv?.ROOMOTE_TASK_INFERENCE_GATEWAY &&
    extraEnv.ROOMOTE_TASK_INFERENCE_TOKEN
  ) {
    env.OPENCODE_CONFIG_CONTENT = rebaseTaskHelperInference(
      env.OPENCODE_CONFIG_CONTENT,
      extraEnv,
    );
  }

  for (const envVarName of DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES) {
    delete env[envVarName];
  }

  delete env.BASH_ENV;

  scrubOpenCodeHelperEnv(env, extraEnv);

  if (isTaskHelperGatewayEnv(extraEnv)) delete env.OPENCODE_AUTH_CONTENT;

  return env;
}

function isTaskHelperGatewayEnv(
  env?: Partial<Record<string, string | undefined>>,
): boolean {
  return Boolean(
    env?.ROOMOTE_TASK_INFERENCE_GATEWAY && env.ROOMOTE_TASK_INFERENCE_TOKEN,
  );
}

export function rebaseTaskHelperInference(
  content: string,
  env: Partial<Record<string, string | undefined>>,
): string {
  const config = JSON.parse(content) as Record<string, unknown>;
  const providers = asRecord(config.provider) ?? {};
  const ids = new Set<string>();
  for (const model of [config.model, config.small_model]) {
    if (typeof model === 'string') ids.add(model.split('/')[0]!);
  }
  const selected = env.R_MODEL?.split('/')[0];
  if (selected) ids.add(selected);
  for (const id of ids) {
    const routeId =
      id === 'openai' && env.R_INFERENCE_GATEWAY_CHATGPT === '1'
        ? CHATGPT_GATEWAY_PROVIDER_ID
        : id;
    const provider = getInferenceGatewayProvider(routeId);
    if (!provider)
      throw new Error(
        `Task helper provider ${id} has no admission-controlled gateway`,
      );
    const existing = asRecord(providers[id]) ?? {};
    providers[id] = {
      ...existing,
      ...(id === 'github-copilot'
        ? { env: ['ROOMOTE_TASK_INFERENCE_TOKEN'] }
        : {}),
      options: {
        ...asRecord(existing.options),
        baseURL: buildInferenceGatewayOpenCodeBaseUrl(
          env.ROOMOTE_TASK_INFERENCE_GATEWAY!,
          provider,
        ),
        apiKey: env.ROOMOTE_TASK_INFERENCE_TOKEN,
      },
    };
  }
  return JSON.stringify({
    ...config,
    provider: Object.fromEntries([...ids].map((id) => [id, providers[id]])),
    enabled_providers: [...ids],
  });
}

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function resolveOpenCodeCommand(args: string[]): {
  command: string;
  args: string[];
} {
  const configuredCommand = process.env.OPENCODE_COMMAND?.trim();

  if (!configuredCommand) {
    return { command: 'opencode', args };
  }

  if (!/\s/u.test(configuredCommand)) {
    return { command: configuredCommand, args };
  }

  return {
    command: 'bash',
    args: [
      '-lc',
      [configuredCommand, ...args.map((arg) => shellEscape(arg))].join(' '),
    ],
  };
}

function stripTerminalControlSequences(value: string): string {
  return value
    .replace(ANSI_CSI_PATTERN, '')
    .replace(ANSI_OSC_PATTERN, '')
    .replace(/\r\n/gu, '\n')
    .replace(/\r/gu, '\n');
}

export function readOpenCodeDebugConfig(): string {
  const command = resolveOpenCodeCommand(['debug', 'config']);

  return execFileSync(command.command, command.args, {
    encoding: 'utf8',
    env: buildOpenCodeCliEnv(),
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
  });
}

function signalProcessTree(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.exitCode !== null || proc.signalCode !== null || !proc.pid) {
    return;
  }

  try {
    process.kill(-proc.pid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      // The process exited between the check and the signal.
    }
  }
}

function stopChildProcess(proc: ChildProcess): void {
  signalProcessTree(proc, 'SIGTERM');
  setTimeout(() => {
    signalProcessTree(proc, 'SIGKILL');
  }, 2_000).unref();
}

const liveOpenCodeSdkServerProcs = new Set<ChildProcess>();

export function killOpenCodeSdkServerProcessesForShutdown(): void {
  for (const proc of liveOpenCodeSdkServerProcs) {
    signalProcessTree(proc, 'SIGKILL');
  }
}

type ManagedOpenCodeSdkServer = {
  close: () => void;
  proc: ChildProcess;
  url: string;
};

type CachedOpenCodeSdkServer = ManagedOpenCodeSdkServer & {
  activeLeases: number;
  cacheKey: string;
  idleTimeout: NodeJS.Timeout | null;
};

type OpenCodeSdkServerLease = {
  release: () => void;
  url: string;
};

function getOpenCodeSdkServerIdleTtlMs(): number {
  const configured = Number.parseInt(
    process.env.OPENCODE_SDK_SERVER_IDLE_TTL_MS ?? '',
    10,
  );

  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_OPENCODE_SDK_SERVER_IDLE_TTL_MS;
}

function resolveConfiguredOpenCodeSdkServerUrl(): string | undefined {
  return (
    process.env.OPENCODE_SDK_SERVER_URL?.trim() ||
    process.env.OPENCODE_SERVER_URL?.trim() ||
    undefined
  );
}

function stableStringifyRecord(
  value: Partial<Record<string, string | undefined>> | undefined,
): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(value ?? {})
        .filter(([, entryValue]) => entryValue !== '')
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entryValue]) => [key, entryValue ?? null]),
    ),
  );
}

function buildOpenCodeSdkServerCacheKey(
  extraEnv?: Partial<Record<string, string | undefined>>,
  options: NonTaskOpenCodeRuntimeOptions = {},
): string {
  const command = resolveOpenCodeCommand([
    'serve',
    `--hostname=${OPENCODE_SDK_SERVER_HOSTNAME}`,
    '--port=0',
  ]);

  return createHash('sha256')
    .update(
      JSON.stringify({
        command,
        extraEnv: stableStringifyRecord(extraEnv),
        options,
        opencodeConfigContent:
          process.env.OPENCODE_CONFIG_CONTENT?.trim() || null,
      }),
    )
    .digest('hex');
}

function formatOpenCodeSdkServerOutput(output: string): string {
  const strippedOutput = stripTerminalControlSequences(output).trim();

  return strippedOutput ? ` Server output: ${strippedOutput}` : '';
}

function reserveTcpPort(hostname: string): Promise<number> {
  const server = createServer();

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.off('error', onError);
    };

    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };

    server.once('error', onError);
    server.listen(0, hostname, () => {
      const address = server.address();

      if (!address || typeof address === 'string') {
        cleanup();
        server.close();
        reject(new Error('Could not reserve an OpenCode SDK server port.'));
        return;
      }

      const reservedPort = address.port;

      server.close((error) => {
        cleanup();

        if (error) {
          reject(error);
          return;
        }

        resolve(reservedPort);
      });
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

async function isOpenCodeSdkServerReady(url: string): Promise<boolean> {
  const abortController = new AbortController();
  const timeout = setTimeout(() => {
    abortController.abort();
  }, OPENCODE_SDK_SERVER_READY_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, { signal: abortController.signal });
    await response.body?.cancel().catch(() => undefined);

    return response.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForOpenCodeSdkServerReady(
  url: string,
  isSettled: () => boolean,
): Promise<void> {
  while (!isSettled()) {
    if (await isOpenCodeSdkServerReady(url)) {
      return;
    }

    await delay(OPENCODE_SDK_SERVER_READY_POLL_INTERVAL_MS);
  }
}

async function startManagedOpenCodeSdkServer(
  timeoutMs: number,
  extraEnv?: Partial<Record<string, string | undefined>>,
  options: NonTaskOpenCodeRuntimeOptions = {},
): Promise<ManagedOpenCodeSdkServer> {
  const port = await reserveTcpPort(OPENCODE_SDK_SERVER_HOSTNAME);
  const url = `http://${OPENCODE_SDK_SERVER_HOSTNAME}:${port}`;
  const command = resolveOpenCodeCommand([
    'serve',
    `--hostname=${OPENCODE_SDK_SERVER_HOSTNAME}`,
    `--port=${port}`,
  ]);
  const env = buildOpenCodeCliEnv(extraEnv, options);
  const taskDataHome = isTaskHelperGatewayEnv(extraEnv)
    ? mkdtempSync(join(tmpdir(), 'roomote-task-helper-data-'))
    : undefined;
  if (taskDataHome) env.XDG_DATA_HOME = taskDataHome;
  const cleanupTaskData = () => {
    if (!taskDataHome) return;
    try {
      rmSync(taskDataHome, { recursive: true, force: true });
    } catch {
      console.warn('[OpenCode] Could not clean up isolated task-helper data.');
    }
  };
  try {
    seedOpenCodePluginDependenciesForEnv(env);
  } catch (error) {
    console.warn(
      `[OpenCode] Failed to seed plugin dependencies before starting the SDK server: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  let proc: ChildProcess;
  try {
    proc = spawn(command.command, command.args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
  } catch (error) {
    cleanupTaskData();
    throw error;
  }
  proc.once('close', () => {
    cleanupTaskData();
    sweepOpenCodeExtractedNativeLibraries();
  });

  liveOpenCodeSdkServerProcs.add(proc);
  proc.once('exit', () => {
    liveOpenCodeSdkServerProcs.delete(proc);
  });

  let output = '';

  return await new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;
      stopChildProcess(proc);
      reject(
        new Error(
          `Timed out waiting for OpenCode SDK server at ${url} after ${timeoutMs}ms.${formatOpenCodeSdkServerOutput(output)}`,
        ),
      );
    }, timeoutMs);

    const finish = (result: ManagedOpenCodeSdkServer): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      stopChildProcess(proc);
      cleanupTaskData();
      reject(error);
    };

    const handleOutput = (chunk: Buffer): void => {
      output += chunk.toString();
    };

    proc.stdout?.on('data', handleOutput);
    proc.stderr?.on('data', handleOutput);
    proc.on('error', fail);
    proc.on('exit', (code, signal) => {
      if (settled) {
        return;
      }

      fail(
        new Error(
          `OpenCode SDK server exited before it was ready at ${url} with code ${String(code)} signal ${String(signal)}.${formatOpenCodeSdkServerOutput(output)}`,
        ),
      );
    });

    void waitForOpenCodeSdkServerReady(url, () => settled)
      .then(() => {
        finish({
          url,
          close: () => stopChildProcess(proc),
          proc,
        });
      })
      .catch(fail);
  });
}

class OpenCodeSdkServerPool {
  private readonly cache = new Map<string, CachedOpenCodeSdkServer>();
  private shutdownRegistered = false;
  private readonly startPromises = new Map<
    string,
    Promise<CachedOpenCodeSdkServer>
  >();

  async lease(params: {
    env?: Partial<Record<string, string | undefined>>;
    ephemeral?: boolean;
    preserveReasoning?: boolean;
    promptOnlySubagents?: boolean;
    reasoningOverride?: { model: string; effort: ReasoningEffort };
    startTimeoutMs: number;
    useConfiguredServer?: boolean;
  }): Promise<OpenCodeSdkServerLease> {
    const configuredUrl =
      params.useConfiguredServer === false
        ? undefined
        : resolveConfiguredOpenCodeSdkServerUrl();

    if (configuredUrl) {
      return {
        url: configuredUrl,
        release: () => undefined,
      };
    }

    this.registerShutdown();

    const cacheKey = buildOpenCodeSdkServerCacheKey(params.env, {
      preserveReasoning: params.preserveReasoning,
      promptOnlySubagents: params.promptOnlySubagents,
      reasoningOverride: params.reasoningOverride,
    });
    const cached = this.cache.get(cacheKey);

    if (cached) {
      return this.createLease(cached, params.ephemeral);
    }

    let startPromise = this.startPromises.get(cacheKey);

    if (!startPromise) {
      startPromise = startManagedOpenCodeSdkServer(
        params.startTimeoutMs,
        params.env,
        {
          preserveReasoning: params.preserveReasoning,
          promptOnlySubagents: params.promptOnlySubagents,
          reasoningOverride: params.reasoningOverride,
        },
      )
        .then((server) => this.cacheStartedServer(cacheKey, server))
        .finally(() => {
          this.startPromises.delete(cacheKey);
        });
      this.startPromises.set(cacheKey, startPromise);
    }

    return this.createLease(await startPromise, params.ephemeral);
  }

  private cacheStartedServer(
    cacheKey: string,
    server: ManagedOpenCodeSdkServer,
  ): CachedOpenCodeSdkServer {
    const cachedServer: CachedOpenCodeSdkServer = {
      ...server,
      activeLeases: 0,
      cacheKey,
      idleTimeout: null,
    };

    server.proc.on('exit', () => {
      if (cachedServer.idleTimeout) {
        clearTimeout(cachedServer.idleTimeout);
        cachedServer.idleTimeout = null;
      }

      if (this.cache.get(cacheKey) === cachedServer) {
        this.cache.delete(cacheKey);
      }
    });

    this.cache.set(cacheKey, cachedServer);
    return cachedServer;
  }

  private close(server: CachedOpenCodeSdkServer): void {
    if (server.idleTimeout) {
      clearTimeout(server.idleTimeout);
      server.idleTimeout = null;
    }

    if (this.cache.get(server.cacheKey) === server) {
      this.cache.delete(server.cacheKey);
    }

    server.close();
  }

  private createLease(
    server: CachedOpenCodeSdkServer,
    ephemeral = false,
  ): OpenCodeSdkServerLease {
    server.activeLeases += 1;

    if (server.idleTimeout) {
      clearTimeout(server.idleTimeout);
      server.idleTimeout = null;
    }

    let released = false;

    return {
      url: server.url,
      release: () => {
        if (released) {
          return;
        }

        released = true;
        server.activeLeases = Math.max(0, server.activeLeases - 1);

        if (ephemeral && server.activeLeases === 0) {
          this.close(server);
          return;
        }

        this.scheduleIdleClose(server);
      },
    };
  }

  private registerShutdown(): void {
    if (this.shutdownRegistered) {
      return;
    }

    this.shutdownRegistered = true;
    process.once('exit', () => {
      killOpenCodeSdkServerProcessesForShutdown();
    });

    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      process.once(signal, () => {
        killOpenCodeSdkServerProcessesForShutdown();

        if (process.listenerCount(signal) === 0) {
          process.kill(process.pid, signal);
        }
      });
    }
  }

  private scheduleIdleClose(server: CachedOpenCodeSdkServer): void {
    if (server.activeLeases > 0 || server.idleTimeout) {
      return;
    }

    server.idleTimeout = setTimeout(() => {
      this.close(server);
    }, getOpenCodeSdkServerIdleTtlMs());
    server.idleTimeout.unref();
  }
}

const sharedOpenCodeSdkServerPool = new OpenCodeSdkServerPool();

export function leaseOpenCodeSdkServer(params: {
  env?: Partial<Record<string, string | undefined>>;
  ephemeral?: boolean;
  preserveReasoning?: boolean;
  promptOnlySubagents?: boolean;
  reasoningOverride?: { model: string; effort: ReasoningEffort };
  startTimeoutMs: number;
  useConfiguredServer?: boolean;
}): Promise<OpenCodeSdkServerLease> {
  return sharedOpenCodeSdkServerPool.lease(params);
}
