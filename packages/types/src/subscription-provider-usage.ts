export type SubscriptionUsageProviderId =
  | 'chatgpt'
  | 'github-copilot'
  | 'kimi-for-coding'
  | 'opencode-go'
  | 'xai-subscription'
  | 'zai'
  | 'zai-coding-plan';

export const API_KEY_SUBSCRIPTION_USAGE_PROVIDER_IDS = [
  'kimi-for-coding',
  'opencode-go',
  'zai',
  'zai-coding-plan',
] as const satisfies readonly SubscriptionUsageProviderId[];

export type ApiKeySubscriptionUsageProviderId =
  (typeof API_KEY_SUBSCRIPTION_USAGE_PROVIDER_IDS)[number];

export function isApiKeySubscriptionUsageProviderId(
  providerId: string,
): providerId is ApiKeySubscriptionUsageProviderId {
  return (
    API_KEY_SUBSCRIPTION_USAGE_PROVIDER_IDS as readonly string[]
  ).includes(providerId);
}

export interface SubscriptionUsageWindow {
  label: string;
  usedPercent?: number;
  used?: number;
  remaining?: number;
  limit?: number;
  unlimited?: boolean;
  resetsAt?: string;
}

export interface SubscriptionUsageCredits {
  balance?: number;
  unlimited?: boolean;
}

export interface SubscriptionProviderUsage {
  providerId: SubscriptionUsageProviderId;
  planType?: string;
  windows: SubscriptionUsageWindow[];
  credits?: SubscriptionUsageCredits;
  fetchedAt: string;
}

export const GITHUB_COPILOT_USAGE_ENDPOINT =
  'https://api.github.com/copilot_internal/user';

export const CHATGPT_USAGE_ENDPOINT =
  'https://chatgpt.com/backend-api/wham/usage';

export const KIMI_FOR_CODING_USAGE_ENDPOINTS = [
  'https://api.kimi.com/coding/v1/usages',
  'https://api.kimi.com/coding/v1/usage',
] as const;

export const OPENCODE_GO_USAGE_ENDPOINT = 'https://opencode.ai/zen/go/v1/usage';

export const XAI_CLI_CHAT_PROXY_BASE_URL = 'https://cli-chat-proxy.grok.com';
export const XAI_USAGE_USER_ENDPOINT = `${XAI_CLI_CHAT_PROXY_BASE_URL}/v1/user`;
export const XAI_USAGE_BILLING_ENDPOINT = `${XAI_CLI_CHAT_PROXY_BASE_URL}/v1/billing?format=credits`;
export const XAI_USAGE_CLI_IDENTITY_HEADERS = {
  'X-XAI-Token-Auth': 'xai-grok-cli',
  'x-grok-client-identifier': 'grok-shell',
  'x-grok-client-mode': 'billing',
} as const;

export const ZAI_USAGE_QUOTA_PATH = '/api/monitor/usage/quota/limit' as const;
export const ZAI_USAGE_HOSTS = {
  global: 'https://api.z.ai',
  china: 'https://open.bigmodel.cn',
} as const;
