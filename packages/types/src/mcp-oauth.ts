import { PRODUCT_NAME } from './constants';

export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

export type OAuthTokenEndpointAuthMethod =
  | 'none'
  | 'client_secret_post'
  | 'client_secret_basic';

export interface OAuthClientInformation {
  client_id: string;
  client_secret?: string;
  client_id_issued_at?: number;
  client_secret_expires_at?: number;
  token_endpoint_auth_method?: OAuthTokenEndpointAuthMethod;
}

export interface OAuthClientMetadata {
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: OAuthTokenEndpointAuthMethod;
  scope?: string;
}

export interface OAuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  scopes_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  response_types_supported: string[];
  grant_types_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface OAuthProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
}

export interface McpConnectionOAuthConfig {
  type: 'oauth_client';
  registered_redirect_uri: string;
  client_id: string;
  client_secret?: string;
  client_id_issued_at?: number;
  client_secret_expires_at?: number;
  token_endpoint_auth_method?: OAuthTokenEndpointAuthMethod;
  linearOrganizationId?: string;
  linearOrganizationName?: string | null;
  linearOrganizationUrlKey?: string | null;
  appUserId?: string;
  linearUserId?: string;
}

export interface McpConnectionSnowflakeConfig {
  type: 'snowflake';
  account: string;
  username: string;
  role: string;
  warehouse?: string;
  database?: string;
  schema?: string;
  encryptedPrivateKey?: string;
  encryptedPrivateKeyPassphrase?: string;
  allowedStatementTypes?: string[];
}

export interface McpConnectionAsanaConfig {
  type: 'asana';
  encryptedToken: string;
}

export interface McpConnectionNotionConfig {
  type: 'notion';
  encryptedToken: string;
}

export interface McpConnectionRipplingConfig {
  type: 'rippling';
  encryptedApiToken: string;
}

export interface McpConnectionGranolaConfig {
  type: 'granola';
  encryptedApiKey: string;
}

export interface McpConnectionElevenLabsConfig {
  type: 'elevenlabs';
  encryptedApiKey: string;
  voiceId: string;
}

export interface OpenAiRealtimeVoiceOption {
  id: string;
  label: string;
  locale?: string;
  recommended?: boolean;
}

export const OPENAI_REALTIME_VOICE_OPTIONS = [
  { id: 'alloy', label: 'Alloy', locale: undefined, recommended: false },
  { id: 'ash', label: 'Ash', locale: undefined, recommended: false },
  { id: 'ballad', label: 'Ballad', locale: undefined, recommended: false },
  { id: 'cedar', label: 'Cedar', locale: undefined, recommended: true },
  { id: 'coral', label: 'Coral', locale: undefined, recommended: false },
  { id: 'echo', label: 'Echo', locale: undefined, recommended: false },
  { id: 'marin', label: 'Marin', locale: undefined, recommended: true },
  { id: 'sage', label: 'Sage', locale: undefined, recommended: false },
  { id: 'shimmer', label: 'Shimmer', locale: undefined, recommended: false },
  { id: 'verse', label: 'Verse', locale: undefined, recommended: false },
] as const satisfies readonly OpenAiRealtimeVoiceOption[];

export type OpenAiRealtimeVoiceId =
  (typeof OPENAI_REALTIME_VOICE_OPTIONS)[number]['id'];

export function isOpenAiRealtimeVoiceId(
  value: unknown,
): value is OpenAiRealtimeVoiceId {
  return (
    typeof value === 'string' &&
    OPENAI_REALTIME_VOICE_OPTIONS.some((option) => option.id === value)
  );
}

export const DEFAULT_OPENAI_REALTIME_VOICE_ID: OpenAiRealtimeVoiceId =
  OPENAI_REALTIME_VOICE_OPTIONS.find((option) => option.locale === 'en-AU')
    ?.id ??
  OPENAI_REALTIME_VOICE_OPTIONS.find((option) => option.id === 'marin')?.id ??
  OPENAI_REALTIME_VOICE_OPTIONS.find((option) => option.recommended)?.id ??
  OPENAI_REALTIME_VOICE_OPTIONS[0]!.id;

export interface McpConnectionVoiceConfig {
  type: 'voice';
  encryptedApiKey: string;
  voiceId?: OpenAiRealtimeVoiceId;
}

export interface McpConnectionXConfig {
  type: 'x';
  encryptedBearerToken: string;
}

export interface McpConnectionExaConfig {
  type: 'exa';
  encryptedApiKey: string;
}

export interface McpConnectionVercelConfig {
  type: 'vercel';
  encryptedAccessToken: string;
  defaultTeamIdOrSlug?: string;
}

export interface McpConnectionGrafanaConfig {
  type: 'grafana';
  baseUrl: string;
  encryptedServiceAccountToken: string;
}

export interface McpConnectionGbrainConfig {
  type: 'gbrain';
  url: string;
  agentClientId: string;
  encryptedAgentClientSecret: string;
  ingestClientId: string;
  encryptedIngestClientSecret: string;
  maintenanceClientId: string;
  encryptedMaintenanceClientSecret: string;
}

export type McpConnectionAuthConfig =
  | McpConnectionOAuthConfig
  | McpConnectionSnowflakeConfig
  | McpConnectionAsanaConfig
  | McpConnectionNotionConfig
  | McpConnectionRipplingConfig
  | McpConnectionGranolaConfig
  | McpConnectionElevenLabsConfig
  | McpConnectionVoiceConfig
  | McpConnectionVercelConfig
  | McpConnectionGrafanaConfig
  | McpConnectionGbrainConfig
  | McpConnectionXConfig
  | McpConnectionExaConfig
  | Record<string, never>;

export type McpConnectionRole =
  | 'default'
  | 'linear_org_install'
  | 'linear_user_link';

export const LINEAR_APP_OAUTH_SCOPES = [
  'read',
  'write',
  'app:assignable',
  'app:mentionable',
] as const;

export const MONDAY_MCP_READ_ONLY_OAUTH_SCOPES = [
  'account:read',
  'assets:read',
  'boards:read',
  'docs:read',
  'me:read',
  'tags:read',
  'teams:read',
  'updates:read',
  'users:read',
  'workspaces:read',
] as const;

export interface McpServerConfig {
  type: 'stdio' | 'sse' | 'streamable-http';

  url?: string;
  headers?: Record<string, string>;

  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;

  disabled?: boolean;
  timeout?: number;
  alwaysAllow?: string[];
  disabledTools?: string[];
  watchPaths?: string[];
}

export interface PkceParams {
  codeVerifier: string;

  codeChallenge: string;

  codeChallengeMethod: 'S256';
}

export type LinkedAccountSetup = {
  text: string;
  docsUrl?: string;
};

export type McpIntegrationOauthScopeMode = 'all' | 'read-only';
export type McpIntegrationConnectionMode = 'oauth' | 'admin_configured';
export type McpIntegrationServerMode =
  | 'upstream_proxy'
  | 'native'
  | 'credential_only';

export type EffectiveMcpIntegrationStatus =
  | 'unavailable'
  | 'not_enabled'
  | 'needs_connection'
  | 'connected';

export type McpIntegrationOauthReadiness =
  | 'not_required'
  | 'ready'
  | 'missing'
  | 'partial';

export type EffectiveMcpIntegration = {
  id: string;
  name: string;
  description: string;
  icon: string;
  connectionScope: 'user' | 'deployment';
  connectionMode: McpIntegrationConnectionMode;
  serverMode: McpIntegrationServerMode;
  available: boolean;
  enabled: boolean;
  authStatus: 'pending' | 'authenticated' | 'error' | null;
  oauthReadiness: McpIntegrationOauthReadiness;
  status: EffectiveMcpIntegrationStatus;
  capabilities: {
    agentTools: boolean;
    toolManagement: boolean;
  };
};

export type NativeIntegrationCatalogEntry = {
  id: string;
  name: string;
  description: string;
  connectionScope: 'user' | 'deployment';
  setupStrategy: 'oauth' | 'settings' | 'keyless';
  status: EffectiveMcpIntegrationStatus;
  enabled: boolean;
  authStatus: 'pending' | 'authenticated' | 'error' | null;
  canConnect: boolean;
};

export type McpIntegrationCategory = 'memory';

export type McpIntegrationOAuthClientEnv = {
  clientIdEnv: string;
  clientSecretEnv?: string;
  tokenEndpointAuthMethod?: OAuthTokenEndpointAuthMethod;
};

export type McpIntegrationOAuthEndpoints = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  tokenEndpointAuthMethod?: OAuthTokenEndpointAuthMethod;
};

export type McpIntegrationAuthorizationParameter = {
  name: string;
  value: string;
};

export type McpIntegration = {
  id: string;
  name: string;
  url?: string;
  description: string;
  icon: string;
  category?: McpIntegrationCategory;
  instructions?: string;
  linkedAccountSetup?: LinkedAccountSetup;
  connectionScope?: 'user' | 'deployment';
  dataPolicy?: 'shared' | 'private';
  authorizationParameters?: McpIntegrationAuthorizationParameter[];
  oauthClientEnv?: McpIntegrationOAuthClientEnv;
  oauthEndpoints?: McpIntegrationOAuthEndpoints;
  oauthResource?: string;
  oauthScopes?: string[];
  oauthScopeSeparator?: ' ' | ',';
  oauthScopeMode?: McpIntegrationOauthScopeMode;
  oauthTokenRequestFormat?: 'form' | 'json';
  oauthPkce?: boolean;
  connectionMode?: McpIntegrationConnectionMode;
  serverMode?: McpIntegrationServerMode;
  supportsKeylessAccess?: boolean;
  authenticatedUrl?: string;
  defaultDisabledTools?: string[];
};

export const RESEND_DEFAULT_DISABLED_TOOL_NAMES = [
  'send-email',
  'send-batch-emails',
  'send-broadcast',
  'update-email',
  'create-contact',
  'update-contact',
  'remove-contact',
  'add-contact-to-segment',
  'remove-contact-from-segment',
  'update-contact-topics',
  'create-contact-import',
  'create-automation',
  'update-automation',
  'send-event',
  'create-api-key',
  'remove-api-key',
  'create-contact-property',
  'update-contact-property',
  'remove-contact-property',
  'update-domain',
  'remove-domain',
  'create-webhook',
  'update-webhook',
] as const;

export const MCP_INTEGRATION_PROXY_PATH_PREFIX = '/api/mcp/';
export const MCP_ROUTING_PROXY_PATH_PREFIX = '/api/mcp-routing/';

export const MCP_INTEGRATIONS: McpIntegration[] = [
  {
    id: 'notion',
    name: 'Notion',
    url: 'https://api.notion.com',
    description: `Connect Notion so your agents can find context and keep shared pages and data sources up to date from ${PRODUCT_NAME} tasks`,
    icon: 'notion',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
    oauthClientEnv: {
      clientIdEnv: 'R_NOTION_CLIENT_ID',
      clientSecretEnv: 'R_NOTION_CLIENT_SECRET',
      tokenEndpointAuthMethod: 'client_secret_basic',
    },
    oauthEndpoints: {
      authorizationEndpoint: 'https://api.notion.com/v1/oauth/authorize',
      tokenEndpoint: 'https://api.notion.com/v1/oauth/token',
      tokenEndpointAuthMethod: 'client_secret_basic',
    },
    oauthTokenRequestFormat: 'json',
    oauthPkce: false,
    authorizationParameters: [{ name: 'owner', value: 'user' }],
    instructions:
      'Use Notion for pages and data sources explicitly shared with the deployment integration. Content outside that connection boundary, including unshared private pages, is unavailable. Notion controls whether the connection may read, update, insert, or comment.',
  },
  {
    id: 'rippling',
    name: 'Rippling',
    description: `Connect Rippling so Brain can keep an authoritative employee directory and reporting structure current for ${PRODUCT_NAME} tasks`,
    icon: 'rippling',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'credential_only',
  },
  {
    id: 'jira',
    name: 'Jira',
    url: 'https://mcp.atlassian.com/v2/mcp?tools=all',
    description: `Access Jira issues, projects, workflows, and JQL search from ${PRODUCT_NAME} tasks`,
    icon: 'jira',
    connectionScope: 'deployment',
    oauthEndpoints: {
      authorizationEndpoint: 'https://auth.atlassian.com/authorize',
      tokenEndpoint: 'https://auth.atlassian.com/oauth/token',
      registrationEndpoint:
        'https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3/dcr/register',
      tokenEndpointAuthMethod: 'none',
    },
    oauthResource: 'https://mcp.atlassian.com/v2/mcp',
    oauthScopes: [
      'read:me',
      'read:account',
      'offline_access',
      'read:jira:agent-interface',
      'search:jira:agent-interface',
    ],
    oauthScopeMode: 'read-only',
    instructions:
      'Use Jira to read issues, projects, workflow metadata, and JQL search results. This connection is read-only and exposes individual Jira tools. Call getAccessibleAtlassianResources to obtain the cloudId before reading Jira data. Existing Atlassian MCP v1 connections must be reconnected by a deployment admin for v2 OAuth consent.',
  },
  {
    id: 'linear',
    name: 'Linear',
    url: 'https://mcp.linear.app/mcp',
    description: `Enable Linear so this deployment can route issue context and task entry through it.`,
    icon: 'linear',
    instructions:
      'Use Linear tools to read and update Linear issues. Add issue discussion with the dedicated comment-creation tool; do not pass comment text to an issue-update or status-update tool. Use issue-update tools only for issue fields such as status, title, description, assignee, or labels. Before calling a mutation tool, follow its advertised input schema exactly. If a Linear tool rejects a request, report the returned tool error verbatim instead of inferring a different failure reason.',
    connectionScope: 'deployment',
    connectionMode: 'oauth',
    serverMode: 'upstream_proxy',
    oauthClientEnv: {
      clientIdEnv: 'R_LINEAR_CLIENT_ID',
      clientSecretEnv: 'R_LINEAR_CLIENT_SECRET',
      tokenEndpointAuthMethod: 'client_secret_post',
    },
    oauthEndpoints: {
      authorizationEndpoint: 'https://linear.app/oauth/authorize',
      tokenEndpoint: 'https://api.linear.app/oauth/token',
    },
    oauthScopeSeparator: ',',
  },
  {
    id: 'monday',
    name: 'monday.com',
    url: 'https://mcp.monday.com/mcp',
    description: `Inspect monday.com boards, items, updates, docs, and workspace context from ${PRODUCT_NAME} tasks`,
    icon: 'monday',
    oauthResource: 'https://mcp.monday.com/mcp',
    oauthScopes: [...MONDAY_MCP_READ_ONLY_OAUTH_SCOPES],
    oauthScopeMode: 'read-only',
    serverMode: 'upstream_proxy',
    instructions:
      'Use monday.com to inspect boards, items, updates, docs, workspaces, forms, automations, meetings, and sprint context. This connection is read-only; do not assume mutation tools are available.',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    url: 'https://mcp.sentry.dev/mcp',
    description: `Enable Sentry so this deployment can access alerts and performance indicators from ${PRODUCT_NAME} tasks.`,
    icon: 'sentry',
    connectionScope: 'deployment',
    instructions:
      'Sentry advertises only a few tools directly (find_organizations, find_projects, search_issues, search_events, get_sentry_resource). Reach everything else (issue details, event stack traces, breadcrumbs, tag values, issue events, releases, traces, replays, attachments, monitors, alert rules, docs) by calling search_sentry_tools with a short query, then execute_sentry_tool with the returned tool name and arguments. Which tools exist depends on the access the admin granted when connecting. Treat Sentry as read-only unless the request explicitly asks to change Sentry state: do not resolve, assign, ignore, or otherwise update issues, and do not create or modify projects, teams, DSNs, or monitors on your own initiative.',
  },
  {
    id: 'buildkite',
    name: 'Buildkite',
    url: 'https://mcp.buildkite.com/mcp/readonly',
    description: `Inspect Buildkite pipelines, builds, jobs, tests, and agents from ${PRODUCT_NAME} tasks`,
    icon: 'buildkite',
    connectionScope: 'deployment',
    oauthResource: 'https://mcp.buildkite.com/mcp/readonly',
    oauthScopes: ['read'],
    oauthScopeMode: 'read-only',
    instructions:
      "Use Buildkite to inspect organizations, pipelines, builds, jobs, logs, artifacts, annotations, tests, clusters, agents, and queues. This connection uses Buildkite's provider-enforced read-only MCP endpoint; do not assume mutation tools are available.",
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    url: 'https://mcp.cloudflare.com/mcp',
    description: `Inspect and operate Cloudflare resources from ${PRODUCT_NAME} tasks`,
    icon: 'cloudflare',
    connectionScope: 'deployment',
    oauthResource: 'https://mcp.cloudflare.com/mcp',
    instructions:
      "Use Cloudflare to search and inspect the deployment's Cloudflare resources. The execute tool can call both read and write Cloudflare APIs; make changes only when the user explicitly requests the specific mutation, and preserve the permissions granted during OAuth consent.",
  },
  {
    id: 'pylon',
    name: 'Pylon',
    url: 'https://mcp.usepylon.com',
    description: `Enable Pylon so this deployment can access customer issues, message history, and account context from ${PRODUCT_NAME} tasks.`,
    icon: 'pylon',
    connectionScope: 'deployment',
  },
  {
    id: 'posthog',
    name: 'PostHog',
    url: 'https://mcp.posthog.com/mcp',
    description: `Access analytics, feature flags, experiments, and error tracking from ${PRODUCT_NAME} tasks`,
    icon: 'posthog',
    connectionScope: 'deployment',
    oauthScopeMode: 'read-only',
  },
  {
    id: 'neon',
    name: 'Neon',
    url: 'https://mcp.neon.tech/mcp',
    description: `Manage and query your DBs from ${PRODUCT_NAME} tasks`,
    icon: 'neon',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    url: 'https://mcp.supabase.com/mcp?read_only=true&features=database',
    description: 'Postgres platform with read-only database tools',
    icon: 'supabase',
  },
  {
    id: 'asana',
    name: 'Asana',
    description: `Connect Asana so your agents can inspect shared workspaces, projects, tasks, teams, and comments from ${PRODUCT_NAME} tasks`,
    icon: 'asana',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
  },
  {
    id: 'snowflake',
    name: 'Snowflake',
    description: `Connect Snowflake so your agents can query and explore your data warehouse from ${PRODUCT_NAME} tasks`,
    icon: 'snowflake',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    description: `Connect Vercel so your agents can inspect shared teams, projects, deployments, domains, and logs from ${PRODUCT_NAME} tasks`,
    icon: 'vercel',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
  },
  {
    id: 'grafana',
    name: 'Grafana',
    description: `Connect Grafana so your agents can inspect shared dashboards, alerting state, annotations, data sources, and monitoring context from ${PRODUCT_NAME} tasks`,
    icon: 'grafana',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
  },
  {
    id: 'betterstack',
    name: 'Better Stack',
    url: 'https://mcp.betterstack.com',
    description: `Enable Better Stack so this deployment can access read-only monitoring and incident context from ${PRODUCT_NAME} tasks.`,
    icon: 'betterstack',
    connectionScope: 'deployment',
    oauthScopes: ['read'],
    oauthScopeMode: 'read-only',
  },
  {
    id: 'railway',
    name: 'Railway',
    url: 'https://mcp.railway.com',
    description: `Access your Railway account, projects, and services from ${PRODUCT_NAME} tasks`,
    icon: 'railway',
    connectionScope: 'deployment',
    serverMode: 'upstream_proxy',
  },
  {
    id: 'resend',
    name: 'Resend',
    url: 'https://mcp.resend.com/mcp',
    description: `Inspect and manage shared email infrastructure through Resend from ${PRODUCT_NAME} tasks.`,
    icon: 'resend',
    connectionScope: 'deployment',
    connectionMode: 'oauth',
    serverMode: 'upstream_proxy',
    oauthEndpoints: {
      authorizationEndpoint: 'https://api.resend.com/oauth/authorize',
      tokenEndpoint: 'https://api.resend.com/oauth/token',
      registrationEndpoint: 'https://api.resend.com/oauth/register',
      tokenEndpointAuthMethod: 'none',
    },
    oauthScopes: ['full_access'],
    defaultDisabledTools: [...RESEND_DEFAULT_DISABLED_TOOL_NAMES],
    instructions:
      'Use Resend to inspect email delivery, received messages, domains, contacts, templates, broadcasts, and related infrastructure. Email sending, credential creation and removal, scheduled-send changes, domain and webhook mutations, automation mutations and triggers, and contact mutations are disabled until a deployment admin explicitly enables those tools.',
  },
  {
    id: 'braintrust',
    name: 'Braintrust',
    url: 'https://api.braintrust.dev/mcp',
    description: `Access prompts, runs and results from ${PRODUCT_NAME} tasks`,
    icon: 'braintrust',
  },
  {
    id: 'granola',
    name: 'Granola',
    description: `Connect Granola so your agents can browse meeting notes, transcripts, decisions, and action items from ${PRODUCT_NAME} tasks`,
    icon: 'granola',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'native',
    instructions:
      'Use Granola to browse and read meeting notes, transcripts, folders, decisions, and action items through the deployment API key. The built-in tools are read-only.',
  },
  {
    id: 'exa',
    name: 'Exa',
    url: 'https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa',
    authenticatedUrl:
      'https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run',
    description: `Enable Exa so your agents can search and fetch the web, with an optional API key for multi-step research from ${PRODUCT_NAME} tasks`,
    icon: 'exa',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'upstream_proxy',
    supportsKeylessAccess: true,
    instructions:
      "Use Exa for web search, page fetching, and advanced filtered search. Keyless access uses Exa's free rate limits and does not include agent_run. When a deployment operator adds an API key, the key stays on the Roomote control plane and agent_run becomes available for usage-based multi-step research.",
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    description: `Connect ElevenLabs so ${PRODUCT_NAME} can narrate feature-demo videos with your voice`,
    icon: 'elevenlabs',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'credential_only',
  },
  {
    id: 'voice',
    name: 'Voice',
    description: `Add an OpenAI key with GPT-Live access so your team can talk to ${PRODUCT_NAME} on a call`,
    icon: 'voice',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'credential_only',
  },
  {
    id: 'supermemory',
    name: 'Supermemory',
    url: 'https://mcp.supermemory.ai/mcp',
    description: `Enable Supermemory so this deployment can save and recall shared memories across ${PRODUCT_NAME} tasks.`,
    icon: 'supermemory',
    category: 'memory',
    connectionScope: 'deployment',
  },
  {
    id: 'x',
    name: 'X',
    url: 'https://api.x.com/mcp',
    description: `Connect X so your agents can search posts, look up users, and pull trends and news into ${PRODUCT_NAME} tasks`,
    icon: 'x',
    connectionScope: 'deployment',
    connectionMode: 'admin_configured',
    serverMode: 'upstream_proxy',
    instructions:
      'Use X to search public posts, look up users and their posts, and pull trends, news, lists, Spaces, and community context. The connection uses an app-only bearer token, so it is read-only public data: posting, bookmarks, DMs, and other user-context tools are not available.',
  },
  {
    id: 'zero',
    name: 'Zero',
    url: 'https://mcp.zero.xyz',
    description: `Enable Zero so this deployment can discover and pay for external capabilities from ${PRODUCT_NAME} tasks`,
    icon: 'zero',
    connectionScope: 'deployment',
    serverMode: 'upstream_proxy',
    oauthScopes: [
      'tools:call',
      'capabilities:read',
      'sessions:create',
      'wallet:spend',
    ],
    instructions: [
      'Zero is available because a deployment operator connected it: the `zero` CLI and skill are installed for this task, and the Zero MCP connector handles authentication and funding.',
      '',
      'Prefer the `zero` CLI for the capability loop: `zero search` → `zero get` → `zero fetch` → `zero review`. Use the Zero MCP tools when the skill requires them for auth or funding.',
      '',
      'Capability spend comes from the deployment-connected Zero wallet. Search is free; paid fetches spend from that wallet. Set `--max-pay` on unfamiliar paid calls.',
      '',
      'Read the packaged `zero` skill before first use for auth, spend caps, and sandbox session exchange details.',
    ].join('\n'),
  },
];

export function getMcpIntegration(id: string): McpIntegration | undefined {
  return MCP_INTEGRATIONS.find((m) => m.id === id);
}

export function getMcpIntegrationConnectionScope(
  integrationOrId: McpIntegration | string | undefined,
  role: McpConnectionRole = 'default',
): 'user' | 'deployment' {
  if (!integrationOrId) {
    return 'user';
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  if (integration?.id === 'linear') {
    if (role === 'linear_user_link') {
      return 'user';
    }

    return 'deployment';
  }

  return integration?.connectionScope ?? 'user';
}

export function getMcpIntegrationDataPolicy(
  integrationOrId: McpIntegration | string | undefined,
): 'shared' | 'private' {
  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;
  return integration?.dataPolicy ?? 'shared';
}

export function getDefaultMcpConnectionRole(
  integrationOrId: McpIntegration | string | undefined,
): McpConnectionRole {
  if (!integrationOrId) {
    return 'default';
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  if (integration?.id === 'linear') {
    return 'linear_org_install';
  }

  return 'default';
}

export function getMcpIntegrationConnectionMode(
  integrationOrId: McpIntegration | string | undefined,
): McpIntegrationConnectionMode {
  if (!integrationOrId) {
    return 'oauth';
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.connectionMode ?? 'oauth';
}

export function isSelfServeMcpIntegration(
  integrationOrId: McpIntegration | string | undefined,
): boolean {
  return getMcpIntegrationConnectionMode(integrationOrId) === 'oauth';
}

export function isNativeMcpIntegration(
  integrationOrId: McpIntegration | string | undefined,
): boolean {
  if (!integrationOrId) {
    return false;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.serverMode === 'native';
}

export function isCredentialOnlyMcpIntegration(
  integrationOrId: McpIntegration | string | undefined,
): boolean {
  if (!integrationOrId) {
    return false;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.serverMode === 'credential_only';
}

export function getMcpIntegrationUpstreamUrl(
  integrationOrId: McpIntegration | string | undefined,
): string | null {
  if (!integrationOrId) {
    return null;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.url ?? null;
}

export function isDeploymentScopedMcpIntegration(
  integrationOrId: McpIntegration | string | undefined,
  role: McpConnectionRole = 'default',
): boolean {
  return (
    getMcpIntegrationConnectionScope(integrationOrId, role) === 'deployment'
  );
}

export function getMcpIntegrationAuthorizationParameters(
  integrationOrId: McpIntegration | string | undefined,
  role: McpConnectionRole = 'default',
): McpIntegrationAuthorizationParameter[] {
  if (!integrationOrId) {
    return [];
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  if (!integration) {
    return [];
  }

  if (integration.id === 'linear') {
    return [
      {
        name: 'actor',
        value: role === 'linear_user_link' ? 'user' : 'app',
      },
    ];
  }

  return integration.authorizationParameters ?? [];
}

export function getMcpIntegrationOauthScopes(
  integrationOrId: McpIntegration | string | undefined,
  role: McpConnectionRole = 'default',
): string[] | undefined {
  if (!integrationOrId) {
    return undefined;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  if (!integration) {
    return undefined;
  }

  if (integration.id === 'linear') {
    return role === 'linear_user_link'
      ? ['read']
      : [...LINEAR_APP_OAUTH_SCOPES];
  }

  return integration.oauthScopes;
}

export function getMcpIntegrationDefaultDisabledTools(
  integrationOrId: McpIntegration | string | undefined,
): readonly string[] {
  if (!integrationOrId) {
    return [];
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.defaultDisabledTools ?? [];
}

export function getMcpIntegrationOauthEndpoints(
  integrationOrId: McpIntegration | string | undefined,
): McpIntegrationOAuthEndpoints | undefined {
  if (!integrationOrId) {
    return undefined;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.oauthEndpoints;
}

export function getMcpIntegrationOauthResource(
  integrationOrId: McpIntegration | string | undefined,
): string | undefined {
  if (!integrationOrId) {
    return undefined;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.oauthResource;
}

export function getMcpIntegrationOauthScopeSeparator(
  integrationOrId: McpIntegration | string | undefined,
): ' ' | ',' {
  if (!integrationOrId) {
    return ' ';
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.oauthScopeSeparator ?? ' ';
}

export function getMcpIntegrationOauthScopeMode(
  integrationOrId: McpIntegration | string | undefined,
  _role: McpConnectionRole = 'default',
): McpIntegrationOauthScopeMode | undefined {
  if (!integrationOrId) {
    return undefined;
  }

  const integration =
    typeof integrationOrId === 'string'
      ? getMcpIntegration(integrationOrId)
      : integrationOrId;

  return integration?.oauthScopeMode;
}

export function isMcpConnectionOAuthConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionOAuthConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'oauth_client',
  );
}

export function isMcpConnectionSnowflakeConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionSnowflakeConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'snowflake',
  );
}

export function isMcpConnectionAsanaConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionAsanaConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'asana',
  );
}

export function isMcpConnectionNotionConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionNotionConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'notion' &&
    'encryptedToken' in authConfig &&
    typeof authConfig.encryptedToken === 'string',
  );
}

export function isMcpConnectionRipplingConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionRipplingConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'rippling' &&
    'encryptedApiToken' in authConfig &&
    typeof authConfig.encryptedApiToken === 'string',
  );
}

export function isMcpConnectionGranolaConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionGranolaConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'granola' &&
    'encryptedApiKey' in authConfig &&
    typeof authConfig.encryptedApiKey === 'string',
  );
}

export function isMcpConnectionExaConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionExaConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'exa' &&
    'encryptedApiKey' in authConfig &&
    typeof authConfig.encryptedApiKey === 'string',
  );
}

export function isMcpConnectionElevenLabsConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionElevenLabsConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'elevenlabs' &&
    'encryptedApiKey' in authConfig &&
    typeof authConfig.encryptedApiKey === 'string' &&
    'voiceId' in authConfig &&
    typeof authConfig.voiceId === 'string',
  );
}

export function isMcpConnectionVoiceConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionVoiceConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'voice' &&
    'encryptedApiKey' in authConfig &&
    typeof authConfig.encryptedApiKey === 'string' &&
    authConfig.encryptedApiKey.length > 0 &&
    (!('voiceId' in authConfig) ||
      authConfig.voiceId === undefined ||
      isOpenAiRealtimeVoiceId(authConfig.voiceId)),
  );
}

export function isMcpConnectionVercelConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionVercelConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'vercel',
  );
}

export function isMcpConnectionXConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionXConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'x' &&
    'encryptedBearerToken' in authConfig &&
    typeof authConfig.encryptedBearerToken === 'string',
  );
}

export function isMcpConnectionGbrainConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionGbrainConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'gbrain' &&
    'url' in authConfig &&
    typeof authConfig.url === 'string' &&
    'agentClientId' in authConfig &&
    typeof authConfig.agentClientId === 'string' &&
    'encryptedAgentClientSecret' in authConfig &&
    typeof authConfig.encryptedAgentClientSecret === 'string' &&
    'ingestClientId' in authConfig &&
    typeof authConfig.ingestClientId === 'string' &&
    'encryptedIngestClientSecret' in authConfig &&
    typeof authConfig.encryptedIngestClientSecret === 'string' &&
    'maintenanceClientId' in authConfig &&
    typeof authConfig.maintenanceClientId === 'string' &&
    'encryptedMaintenanceClientSecret' in authConfig &&
    typeof authConfig.encryptedMaintenanceClientSecret === 'string',
  );
}

export function isMcpConnectionGrafanaConfig(
  authConfig: McpConnectionAuthConfig | null | undefined,
): authConfig is McpConnectionGrafanaConfig {
  return Boolean(
    authConfig &&
    typeof authConfig === 'object' &&
    'type' in authConfig &&
    authConfig.type === 'grafana',
  );
}

const GRAFANA_APP_ROUTE_SEGMENTS = new Set([
  'alerting',
  'connections',
  'dashboards',
  'datasources',
  'd',
  'd-solo',
  'explore',
]);

function findGrafanaPluginRouteIndex(pathnameSegments: string[]): number {
  if (
    pathnameSegments[0]?.toLowerCase() === 'a' &&
    pathnameSegments[2]?.toLowerCase() === 'a'
  ) {
    return 2;
  }

  if (
    pathnameSegments[0]?.toLowerCase() === 'a' &&
    pathnameSegments[1]?.toLowerCase() !== 'grafana'
  ) {
    return 0;
  }

  for (let index = pathnameSegments.length - 2; index >= 1; index -= 1) {
    if (pathnameSegments[index]?.toLowerCase() === 'a') {
      return index;
    }
  }

  return -1;
}

export function normalizeGrafanaBaseUrl(value: string): string {
  const url = new URL(value.trim());
  const pathnameSegments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const grafanaRouteIndex = pathnameSegments.findIndex((segment) =>
    GRAFANA_APP_ROUTE_SEGMENTS.has(segment.toLowerCase()),
  );
  const normalizedRouteIndex =
    grafanaRouteIndex === -1
      ? findGrafanaPluginRouteIndex(pathnameSegments)
      : grafanaRouteIndex;
  const normalizedSegments =
    normalizedRouteIndex === -1
      ? pathnameSegments
      : pathnameSegments.slice(0, normalizedRouteIndex);

  url.pathname =
    normalizedSegments.length > 0 ? `/${normalizedSegments.join('/')}` : '/';
  url.search = '';
  url.hash = '';

  return url.toString().replace(/\/$/u, '');
}
