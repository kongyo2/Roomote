import type { SetupModelProviderId } from './model-provider-config';
import {
  OPENCODE_GO_API_KEY_ENV_VAR_NAME,
  ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME,
} from './model-provider-config';
import {
  getOpenAiCompatibleProviderInstance,
  isOpenAiCompatibleProviderEnvVarName,
  isOpenAiCompatibleProviderId,
  parseOpenAiCompatibleBaseUrlEnvVarName,
} from './openai-compatible-providers';

export const INFERENCE_GATEWAY_URL_ENV_VAR_NAME = 'R_INFERENCE_GATEWAY_URL';

export const INFERENCE_GATEWAY_KEYS_ENV_VAR_NAME = 'R_INFERENCE_GATEWAY_KEYS';

export const BEDROCK_MANTLE_OPENCODE_PROVIDER_ID = 'bedrock-mantle';

export const BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID =
  'bedrock-mantle-openai';

export const AMAZON_BEDROCK_OPENCODE_PROVIDER_ID = 'amazon-bedrock';

export const INFERENCE_GATEWAY_REGION_PATTERN =
  /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/u;

export const INFERENCE_GATEWAY_RESOURCE_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu;

export const DEFAULT_BEDROCK_MANTLE_REGION = 'us-east-1';

export const CHATGPT_GATEWAY_PROVIDER_ID = 'openai-chatgpt';

export const CHATGPT_CODEX_UPSTREAM_BASE_URL = 'https://chatgpt.com';
export const CHATGPT_CODEX_UPSTREAM_PATH = '/backend-api/codex/responses';

export const CHATGPT_ACCOUNT_ID_HEADER = 'ChatGPT-Account-Id';

export const INFERENCE_GATEWAY_CHATGPT_ENV_VAR_NAME =
  'R_INFERENCE_GATEWAY_CHATGPT';

export const INFERENCE_GATEWAY_GITHUB_COPILOT_ENV_VAR_NAME =
  'R_INFERENCE_GATEWAY_GITHUB_COPILOT';

export const INFERENCE_GATEWAY_XAI_ENV_VAR_NAME = 'R_INFERENCE_GATEWAY_XAI';

interface InferenceGatewayAuthHeader {
  name: string;
  scheme?: 'bearer';
}

export type InferenceGatewayAuthStrategy =
  | 'api-key'
  | 'chatgpt-oauth'
  | 'github-copilot-oauth'
  | 'xai-oauth';

export interface InferenceGatewayProvider {
  id:
    | SetupModelProviderId
    | typeof BEDROCK_MANTLE_OPENCODE_PROVIDER_ID
    | typeof BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID
    | typeof CHATGPT_GATEWAY_PROVIDER_ID;
  name: string;
  envVarNames: readonly string[];
  gatewayEnvVarNames?: readonly string[];
  authStrategy?: InferenceGatewayAuthStrategy;
  upstreamBaseUrl?: string;
  upstreamBaseUrlEnvVarName?: string;
  collapseToPath?: string;
  region?: {
    envVarName: string;
    default: string;
    baseUrls?: Readonly<Record<string, string>>;
  };
  resource?: {
    envVarName: string;
  };
  authHeader?: InferenceGatewayAuthHeader;
  pathAuthHeaders?: readonly {
    pathPrefix: string;
    authHeader: InferenceGatewayAuthHeader;
  }[];
  optionalApiKey?: boolean;
  allowedPaths: readonly string[];
  allowNestedPaths?: boolean;
  nestedAllowedPaths?: readonly string[];
  openCodeBaseUrlSuffix: string;
}

const OPENAI_COMPATIBLE_INFERENCE_PATHS: readonly string[] = [
  '/v1/chat/completions',
  '/v1/completions',
  '/v1/embeddings',
  '/v1/models',
];

const OPENAI_RESPONSES_INFERENCE_PATHS: readonly string[] = ['/v1/responses'];

const ANTHROPIC_COMPATIBLE_INFERENCE_PATHS: readonly string[] = [
  '/v1/messages',
  '/v1/messages/count_tokens',
  '/v1/models',
];

const DEEPSEEK_INFERENCE_PATHS: readonly string[] = [
  '/chat/completions',
  '/responses',
  '/models',
];

const ZAI_INFERENCE_PATHS: readonly string[] = [
  '/chat/completions',
  '/completions',
  '/embeddings',
  '/models',
];

export const INFERENCE_GATEWAY_PROVIDERS: readonly InferenceGatewayProvider[] =
  [
    {
      id: 'roomote',
      name: 'Roomote inference',
      envVarNames: [ROOMOTE_INFERENCE_API_KEY_ENV_VAR_NAME],
      upstreamBaseUrl: 'https://openrouter.ai/api',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      envVarNames: ['OPENROUTER_API_KEY'],
      upstreamBaseUrl: 'https://openrouter.ai/api',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'anthropic',
      name: 'Anthropic',
      envVarNames: ['ANTHROPIC_API_KEY'],
      upstreamBaseUrl: 'https://api.anthropic.com',
      authHeader: { name: 'x-api-key' },
      allowedPaths: ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'openai',
      name: 'OpenAI',
      envVarNames: ['OPENAI_API_KEY'],
      upstreamBaseUrl: 'https://api.openai.com',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: [
        '/v1/chat/completions',
        '/v1/responses',
        '/v1/embeddings',
        '/v1/models',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'azure',
      name: 'Azure OpenAI',
      envVarNames: ['AZURE_API_KEY'],
      upstreamBaseUrl: 'https://{resource}.openai.azure.com/openai',
      resource: { envVarName: 'AZURE_RESOURCE_NAME' },
      authHeader: { name: 'api-key' },
      allowedPaths: [
        '/v1/chat/completions',
        '/v1/responses',
        '/v1/embeddings',
        '/v1/models',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'azure-cognitive-services',
      name: 'Azure AI Foundry',
      envVarNames: ['AZURE_COGNITIVE_SERVICES_API_KEY'],
      upstreamBaseUrl: 'https://{resource}.cognitiveservices.azure.com/openai',
      resource: {
        envVarName: 'AZURE_COGNITIVE_SERVICES_RESOURCE_NAME',
      },
      authHeader: { name: 'api-key' },
      allowedPaths: [
        '/v1/chat/completions',
        '/v1/responses',
        '/v1/embeddings',
        '/v1/models',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'google',
      name: 'Google Gemini',
      envVarNames: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
      upstreamBaseUrl: 'https://generativelanguage.googleapis.com',
      authHeader: { name: 'x-goog-api-key' },
      allowedPaths: ['/v1beta/models', '/v1/models'],
      allowNestedPaths: true,
      openCodeBaseUrlSuffix: '/v1beta',
    },
    {
      id: 'vercel',
      name: 'Vercel AI Gateway',
      envVarNames: ['AI_GATEWAY_API_KEY'],
      upstreamBaseUrl: 'https://ai-gateway.vercel.sh',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: ['/v1/ai'],
      allowNestedPaths: true,
      openCodeBaseUrlSuffix: '/v1/ai',
    },
    {
      id: 'requesty',
      name: 'Requesty',
      envVarNames: ['REQUESTY_API_KEY'],
      upstreamBaseUrl: 'https://router.requesty.ai',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'baseten',
      name: 'Baseten',
      envVarNames: ['BASETEN_API_KEY'],
      upstreamBaseUrl: 'https://inference.baseten.co',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'togetherai',
      name: 'Together AI',
      envVarNames: ['TOGETHER_API_KEY'],
      upstreamBaseUrl: 'https://api.together.xyz',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      envVarNames: ['DEEPSEEK_API_KEY'],
      upstreamBaseUrl: 'https://api.deepseek.com',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: DEEPSEEK_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '',
    },
    {
      id: 'moonshotai',
      name: 'Moonshot AI',
      envVarNames: ['MOONSHOT_API_KEY'],
      upstreamBaseUrl: 'https://api.moonshot.ai',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'kimi-for-coding',
      name: 'Kimi for Coding',
      envVarNames: ['KIMI_API_KEY'],
      upstreamBaseUrl: 'https://api.kimi.com/coding',
      authHeader: { name: 'x-api-key' },
      allowedPaths: ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'minimax',
      name: 'MiniMax',
      envVarNames: ['MINIMAX_API_KEY'],
      upstreamBaseUrl: 'https://api.minimax.io/anthropic',
      authHeader: { name: 'x-api-key' },
      allowedPaths: ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'opencode',
      name: 'OpenCode Zen',
      envVarNames: ['OPENCODE_API_KEY'],
      upstreamBaseUrl: 'https://opencode.ai/zen',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      pathAuthHeaders: [
        { pathPrefix: '/v1/messages', authHeader: { name: 'x-api-key' } },
        { pathPrefix: '/v1/models/', authHeader: { name: 'x-goog-api-key' } },
      ],
      allowedPaths: [
        ...OPENAI_COMPATIBLE_INFERENCE_PATHS,
        ...OPENAI_RESPONSES_INFERENCE_PATHS,
        ...ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      ],
      nestedAllowedPaths: ['/v1/models'],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'opencode-go',
      name: 'OpenCode Go',
      envVarNames: [OPENCODE_GO_API_KEY_ENV_VAR_NAME],
      upstreamBaseUrl: 'https://opencode.ai/zen/go',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      pathAuthHeaders: [
        { pathPrefix: '/v1/messages', authHeader: { name: 'x-api-key' } },
      ],
      allowedPaths: [
        ...OPENAI_COMPATIBLE_INFERENCE_PATHS,
        ...OPENAI_RESPONSES_INFERENCE_PATHS,
        ...ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'xai',
      name: 'xAI',
      authStrategy: 'xai-oauth',
      envVarNames: ['XAI_API_KEY'],
      upstreamBaseUrl: 'https://api.x.ai',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: [
        '/v1/chat/completions',
        '/v1/responses',
        '/v1/embeddings',
        '/v1/models',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'zai',
      name: 'Z.AI',
      envVarNames: ['ZAI_API_KEY'],
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: ZAI_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '',
      region: {
        envVarName: 'ZAI_REGION',
        default: 'global',
        baseUrls: {
          global: 'https://api.z.ai/api/paas/v4',
          china: 'https://open.bigmodel.cn/api/paas/v4',
        },
      },
    },
    {
      id: 'zai-coding-plan',
      name: 'Z.AI Coding Plan',
      envVarNames: ['ZAI_CODING_PLAN_API_KEY'],
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: ZAI_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '',
      region: {
        envVarName: 'ZAI_CODING_PLAN_REGION',
        default: 'global',
        baseUrls: {
          global: 'https://api.z.ai/api/coding/paas/v4',
          china: 'https://open.bigmodel.cn/api/coding/paas/v4',
        },
      },
    },
    {
      id: 'github-copilot',
      name: 'GitHub Copilot',
      authStrategy: 'github-copilot-oauth',
      envVarNames: [],
      upstreamBaseUrl: 'https://api.githubcopilot.com',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: [
        '/chat/completions',
        '/responses',
        '/v1/chat/completions',
        '/v1/responses',
        '/models',
        '/v1/models',
      ],
      openCodeBaseUrlSuffix: '',
    },
    {
      id: BEDROCK_MANTLE_OPENCODE_PROVIDER_ID,
      name: 'Amazon Bedrock',
      envVarNames: ['AWS_BEARER_TOKEN_BEDROCK'],
      upstreamBaseUrl: 'https://bedrock-mantle.{region}.api.aws/anthropic',
      region: {
        envVarName: 'AWS_REGION',
        default: DEFAULT_BEDROCK_MANTLE_REGION,
      },
      authHeader: { name: 'x-api-key' },
      allowedPaths: ANTHROPIC_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: BEDROCK_MANTLE_OPENAI_OPENCODE_PROVIDER_ID,
      name: 'Amazon Bedrock',
      envVarNames: ['AWS_BEARER_TOKEN_BEDROCK'],
      upstreamBaseUrl: 'https://bedrock-mantle.{region}.api.aws/openai',
      region: {
        envVarName: 'AWS_REGION',
        default: DEFAULT_BEDROCK_MANTLE_REGION,
      },
      authHeader: { name: 'x-api-key' },
      allowedPaths: OPENAI_RESPONSES_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: AMAZON_BEDROCK_OPENCODE_PROVIDER_ID,
      name: 'Amazon Bedrock',
      envVarNames: ['AWS_BEARER_TOKEN_BEDROCK'],
      upstreamBaseUrl: 'https://bedrock-runtime.{region}.amazonaws.com',
      region: {
        envVarName: 'AWS_REGION',
        default: DEFAULT_BEDROCK_MANTLE_REGION,
      },
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: ['/model'],
      allowNestedPaths: true,
      openCodeBaseUrlSuffix: '',
    },
    {
      id: 'openai-compatible',
      name: 'OpenAI-compatible',
      envVarNames: ['OPENAI_COMPATIBLE_API_KEY'],
      gatewayEnvVarNames: [
        'OPENAI_COMPATIBLE_BASE_URL',
        'OPENAI_COMPATIBLE_API_KEY',
      ],
      upstreamBaseUrlEnvVarName: 'OPENAI_COMPATIBLE_BASE_URL',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      optionalApiKey: true,
      allowedPaths: [
        ...OPENAI_COMPATIBLE_INFERENCE_PATHS,
        ...OPENAI_RESPONSES_INFERENCE_PATHS,
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'litellm',
      name: 'LiteLLM',
      envVarNames: ['LITELLM_API_KEY'],
      gatewayEnvVarNames: ['LITELLM_BASE_URL', 'LITELLM_API_KEY'],
      upstreamBaseUrlEnvVarName: 'LITELLM_BASE_URL',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'ollama',
      name: 'Ollama',
      envVarNames: [],
      gatewayEnvVarNames: ['OLLAMA_BASE_URL'],
      upstreamBaseUrlEnvVarName: 'OLLAMA_BASE_URL',
      optionalApiKey: true,
      allowedPaths: [
        ...OPENAI_COMPATIBLE_INFERENCE_PATHS,
        '/api/tags',
        '/api/ps',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: 'vllm',
      name: 'vLLM',
      envVarNames: ['VLLM_API_KEY'],
      gatewayEnvVarNames: ['VLLM_BASE_URL', 'VLLM_API_KEY'],
      upstreamBaseUrlEnvVarName: 'VLLM_BASE_URL',
      authHeader: { name: 'authorization', scheme: 'bearer' },
      optionalApiKey: true,
      allowedPaths: OPENAI_COMPATIBLE_INFERENCE_PATHS,
      openCodeBaseUrlSuffix: '/v1',
    },
    {
      id: CHATGPT_GATEWAY_PROVIDER_ID,
      name: 'ChatGPT Subscription',
      authStrategy: 'chatgpt-oauth',
      envVarNames: [],
      upstreamBaseUrl: CHATGPT_CODEX_UPSTREAM_BASE_URL,
      collapseToPath: CHATGPT_CODEX_UPSTREAM_PATH,
      authHeader: { name: 'authorization', scheme: 'bearer' },
      allowedPaths: [
        '/responses',
        '/v1/responses',
        '/chat/completions',
        '/v1/chat/completions',
      ],
      openCodeBaseUrlSuffix: '/v1',
    },
  ];

export const INFERENCE_GATEWAY_PROVIDER_ENV_VAR_NAMES: readonly string[] =
  INFERENCE_GATEWAY_PROVIDERS.flatMap(
    (provider) => provider.gatewayEnvVarNames ?? provider.envVarNames,
  );

export function getInferenceGatewayProvider(
  providerId: string,
): InferenceGatewayProvider | undefined {
  const builtin = INFERENCE_GATEWAY_PROVIDERS.find(
    (provider) => provider.id === providerId,
  );

  if (builtin) {
    return builtin;
  }

  if (!isOpenAiCompatibleProviderId(providerId)) {
    return undefined;
  }

  const instance = getOpenAiCompatibleProviderInstance(providerId);
  if (!instance) {
    return undefined;
  }

  return {
    id: instance.id as SetupModelProviderId,
    name: instance.label,
    envVarNames: [instance.apiKeyEnvVarName],
    gatewayEnvVarNames: [instance.baseUrlEnvVarName, instance.apiKeyEnvVarName],
    upstreamBaseUrlEnvVarName: instance.baseUrlEnvVarName,
    authHeader: { name: 'authorization', scheme: 'bearer' },
    optionalApiKey: true,
    allowedPaths: [
      ...OPENAI_COMPATIBLE_INFERENCE_PATHS,
      ...OPENAI_RESPONSES_INFERENCE_PATHS,
    ],
    openCodeBaseUrlSuffix: '/v1',
  };
}

const INFERENCE_GATEWAY_PROVIDER_ENV_VAR_NAME_SET = new Set(
  INFERENCE_GATEWAY_PROVIDER_ENV_VAR_NAMES,
);

export function isInferenceGatewayCoveredEnvVar(envVarName: string): boolean {
  return (
    INFERENCE_GATEWAY_PROVIDER_ENV_VAR_NAME_SET.has(envVarName) ||
    isOpenAiCompatibleProviderEnvVarName(envVarName)
  );
}

export function getInferenceGatewayProviderByEnvVarName(
  envVarName: string,
): InferenceGatewayProvider | undefined {
  const builtin = INFERENCE_GATEWAY_PROVIDERS.find((provider) =>
    (provider.gatewayEnvVarNames ?? provider.envVarNames).includes(envVarName),
  );

  if (builtin) {
    return builtin;
  }

  const openAiCompatible =
    parseOpenAiCompatibleBaseUrlEnvVarName(envVarName) ??
    (isOpenAiCompatibleProviderEnvVarName(envVarName)
      ? (() => {
          if (envVarName.endsWith('_API_KEY')) {
            return parseOpenAiCompatibleBaseUrlEnvVarName(
              `${envVarName.slice(0, -'_API_KEY'.length)}_BASE_URL`,
            );
          }
          if (envVarName.endsWith('_LABEL')) {
            return parseOpenAiCompatibleBaseUrlEnvVarName(
              `${envVarName.slice(0, -'_LABEL'.length)}_BASE_URL`,
            );
          }
          return null;
        })()
      : null);

  return openAiCompatible
    ? getInferenceGatewayProvider(openAiCompatible.id)
    : undefined;
}

export function parseInferenceGatewayKeys(
  value: string | undefined | null,
): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;

  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }

  return value.slice(0, end);
}

export function buildInferenceGatewayOpenCodeBaseUrl(
  gatewayUrl: string,
  provider: InferenceGatewayProvider,
): string {
  return `${stripTrailingSlashes(gatewayUrl)}/${provider.id}${provider.openCodeBaseUrlSuffix}`;
}

export function buildInferenceGatewayUrl(platformApiUrl: string): string {
  return `${stripTrailingSlashes(platformApiUrl)}/api/inference`;
}
