export type RoutePolicyClass =
  | 'public'
  | 'webhook'
  | 'user'
  | 'task-token'
  | 'authenticated'
  | 'roomote-mcp'
  | 'admin';

export type RouteRateLimitKeySource =
  | 'client'
  | 'principal'
  | 'state-token'
  | 'webhook-credential';

export type RouteRateLimit = {
  keySource: RouteRateLimitKeySource;
  limit: number;
  windowSeconds: number;
};

export type RoutePolicyRule = {
  name: string;
  match:
    | { type: 'exact'; path: string }
    | {
        type: 'prefix';
        path: string;
      };
  policy: RoutePolicyClass;
  rateLimits?: readonly RouteRateLimit[];
  errorFormat?: 'plain' | 'json-rpc';
};

const WEBHOOK_RATE_LIMITS: readonly RouteRateLimit[] = [
  {
    keySource: 'client',
    limit: 1200,
    windowSeconds: 60,
  },
];

export const ROUTE_POLICY_RULES: readonly RoutePolicyRule[] = [
  {
    name: 'health-root',
    match: { type: 'exact', path: '/' },
    policy: 'public',
  },
  {
    name: 'health-api',
    match: { type: 'prefix', path: '/health/api' },
    policy: 'public',
  },
  {
    name: 'health-liveness',
    match: { type: 'prefix', path: '/health/liveness' },
    policy: 'public',
  },
  {
    name: 'health-controller',
    match: { type: 'prefix', path: '/health/controller' },
    policy: 'public',
  },
  {
    name: 'health-bullmq',
    match: { type: 'prefix', path: '/health/bullmq' },
    policy: 'public',
  },
  {
    name: 'roomote-mcp-oauth-protected-resource-metadata',
    match: {
      type: 'exact',
      path: '/.well-known/oauth-protected-resource/api/mcp-routing/roomote',
    },
    policy: 'public',
  },
  {
    name: 'roomote-mcp-oauth-protected-resource-metadata-canonical',
    match: {
      type: 'exact',
      path: '/.well-known/oauth-protected-resource/mcp',
    },
    policy: 'public',
  },

  {
    name: 'oidc-discovery',
    match: { type: 'exact', path: '/.well-known/openid-configuration' },
    policy: 'public',
  },
  {
    name: 'oidc-jwks',
    match: { type: 'exact', path: '/api/oidc/jwks' },
    policy: 'public',
  },

  {
    name: 'webhook-teams-auth-resume',
    match: { type: 'exact', path: '/api/webhooks/teams/auth/resume' },
    policy: 'webhook',
    rateLimits: [
      { keySource: 'state-token', limit: 10, windowSeconds: 60 },
      { keySource: 'client', limit: 300, windowSeconds: 60 },
    ],
  },
  {
    name: 'webhook-slack-auth-resume',
    match: { type: 'exact', path: '/api/webhooks/slack/auth/resume' },
    policy: 'webhook',
    rateLimits: [
      { keySource: 'state-token', limit: 10, windowSeconds: 60 },
      { keySource: 'client', limit: 300, windowSeconds: 60 },
    ],
  },

  {
    name: 'webhook-github',
    match: { type: 'prefix', path: '/api/webhooks/github' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-gitlab',
    match: { type: 'prefix', path: '/api/webhooks/gitlab' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-gitea',
    match: { type: 'prefix', path: '/api/webhooks/gitea' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-bitbucket',
    match: { type: 'prefix', path: '/api/webhooks/bitbucket' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-ado',
    match: { type: 'prefix', path: '/api/webhooks/ado' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-slack',
    match: { type: 'prefix', path: '/api/webhooks/slack' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-linear',
    match: { type: 'prefix', path: '/api/webhooks/linear' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-teams',
    match: { type: 'prefix', path: '/api/webhooks/teams' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-telegram',
    match: { type: 'prefix', path: '/api/webhooks/telegram' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-agentmail',
    match: { type: 'prefix', path: '/api/webhooks/agentmail' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'webhook-custom-automation',
    match: { type: 'prefix', path: '/api/webhooks/custom-automations' },
    policy: 'webhook',
    rateLimits: [
      { keySource: 'client', limit: 60, windowSeconds: 60 },
      { keySource: 'webhook-credential', limit: 15, windowSeconds: 60 },
    ],
  },
  {
    name: 'webhook-built-in-automation',
    match: { type: 'prefix', path: '/api/webhooks/built-in-automations' },
    policy: 'webhook',
    rateLimits: [
      { keySource: 'client', limit: 60, windowSeconds: 60 },
      { keySource: 'webhook-credential', limit: 15, windowSeconds: 60 },
    ],
  },
  {
    name: 'internal-discord-event-processing',
    match: { type: 'exact', path: '/api/internal/discord/events/process' },
    policy: 'webhook',
  },
  {
    name: 'internal-discord-events',
    match: { type: 'prefix', path: '/api/internal/discord/events' },
    policy: 'webhook',
    rateLimits: WEBHOOK_RATE_LIMITS,
  },
  {
    name: 'internal-cloud-deployment-access',
    match: { type: 'exact', path: '/api/internal/cloud/deployment-access' },
    policy: 'webhook',
  },
  {
    name: 'internal-credential-egress',
    match: { type: 'prefix', path: '/api/internal/credential-egress' },
    policy: 'webhook',
  },

  {
    name: 'credential-egress-proxy',
    match: { type: 'prefix', path: '/api/credential-egress' },
    policy: 'webhook',
    rateLimits: [
      {
        keySource: 'client',
        limit: 300,
        windowSeconds: 60,
      },
    ],
  },

  {
    name: 'inference',
    match: { type: 'prefix', path: '/api/inference' },
    policy: 'task-token',
  },

  {
    name: 'brain-inference',
    match: { type: 'prefix', path: '/api/brain/inference' },
    policy: 'webhook',
  },

  {
    name: 'tts',
    match: { type: 'prefix', path: '/api/tts' },
    policy: 'task-token',
    rateLimits: [
      {
        keySource: 'principal',
        limit: 60,
        windowSeconds: 60,
      },
    ],
  },

  {
    name: 'roomote-member-artifact-download',
    match: { type: 'exact', path: '/mcp/task-outputs/download' },
    policy: 'roomote-mcp',
  },
  {
    name: 'roomote-public-mcp',
    match: { type: 'exact', path: '/mcp' },
    policy: 'roomote-mcp',
    errorFormat: 'json-rpc',
  },
  {
    name: 'roomote-member-models',
    match: { type: 'exact', path: '/mcp/models' },
    policy: 'roomote-mcp',
  },
  {
    name: 'roomote-mcp',
    match: { type: 'exact', path: '/api/mcp-routing/roomote' },
    policy: 'roomote-mcp',
    errorFormat: 'json-rpc',
  },
  {
    name: 'mcp-routing',
    match: { type: 'prefix', path: '/api/mcp-routing' },
    policy: 'authenticated',
    errorFormat: 'json-rpc',
  },

  {
    name: 'mcp',
    match: { type: 'prefix', path: '/api/mcp' },
    policy: 'authenticated',
    errorFormat: 'json-rpc',
  },

  {
    name: 'task-runs',
    match: { type: 'prefix', path: '/api/task-runs' },
    policy: 'authenticated',
  },

  {
    name: 'artifacts',
    match: { type: 'prefix', path: '/api/artifacts' },
    policy: 'task-token',
  },
  {
    name: 'task-artifacts',
    match: { type: 'prefix', path: '/api/tasks' },
    policy: 'task-token',
  },

  {
    name: 'trpc',
    match: { type: 'prefix', path: '/trpc' },
    policy: 'authenticated',
  },

  {
    name: 'admin',
    match: { type: 'prefix', path: '/admin' },
    policy: 'admin',
  },
];

function ruleMatches(rule: RoutePolicyRule, path: string): boolean {
  if (rule.match.type === 'exact') {
    return path === rule.match.path;
  }

  return path === rule.match.path || path.startsWith(`${rule.match.path}/`);
}

export function findRoutePolicyRule(path: string): RoutePolicyRule | undefined {
  return ROUTE_POLICY_RULES.find((rule) => ruleMatches(rule, path));
}
