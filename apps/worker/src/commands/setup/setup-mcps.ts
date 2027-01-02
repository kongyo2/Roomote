import * as path from 'node:path';
import { HTTP_INTEGRATIONS_BROKER } from '../../mcp-provenance';

import {
  HTTP_INTEGRATIONS_MCP_ID,
  HTTP_INTEGRATIONS_MCP_PATH,
} from '@roomote/sdk/client';

import {
  BRAIN_MCP_ID,
  BRAIN_PROXY_PATH,
  CUSTOM_MCP_PROXY_PATH_PREFIX,
  getMcpIntegrationUpstreamUrl,
  isCredentialOnlyMcpIntegration,
  isReservedRuntimeMcpEnvVarName,
  isRoomoteNamespacedEnvVarName,
  MCP_INTEGRATIONS,
  REFUSED_ENV_REFERENCE_PLACEHOLDER,
  type EnvironmentMcpServers,
} from '@roomote/types';

import {
  collectEnvVarReferences,
  redactEnvVarReferences,
  substituteEnvVars,
} from '../../env';

const roomoteMcpPath = process.argv[1]
  ? path.join(
      path.dirname(path.resolve(process.argv[1])),
      'mcp/roomote-mcp-server/index.js',
    )
  : path.join(
      process.env.HOME || '/home/roomote',
      'worker/dist/mcp/roomote-mcp-server/index.js',
    );

export const BUILT_IN_MCPS: Record<string, McpServerConfig> = {
  roomote: {
    type: 'stdio',
    command: 'node',
    args: [roomoteMcpPath],
  },
};

interface McpStreamableHttpConfig {
  type: 'streamable-http';
  roomoteManaged?: typeof HTTP_INTEGRATIONS_BROKER;
  url: string;
  headers?: Record<string, string>;
}

interface McpStdioConfig {
  type: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

type McpServerConfig = McpStreamableHttpConfig | McpStdioConfig;

interface UserMcpServerConfig {
  url: string;
  headers?: Record<string, string>;
}

interface IntegrationProxyConfig {
  id: string;
  name: string;
  proxyPath: string;
  upstreamOrigin?: string;
  upstreamPath?: string;
}

function buildMcpSubstitutionLookup(
  taskEnv: Record<string, string> | undefined,
  operatorEnvVars: Record<string, string> | undefined,
): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(taskEnv ?? {}).filter(
        ([name]) => !isReservedRuntimeMcpEnvVarName(name),
      ),
    ),
    ...Object.fromEntries(
      Object.entries(operatorEnvVars ?? {}).filter(
        ([name]) => !isRoomoteNamespacedEnvVarName(name),
      ),
    ),
  };
}

function warnUnresolvableConfigReferences(options: {
  serverName: string;
  field: 'env' | 'headers';
  values: Record<string, string>;
  lookup: Record<string, string>;
}): void {
  const warnedNames = new Set<string>();

  for (const value of Object.values(options.values)) {
    for (const name of collectEnvVarReferences(value)) {
      if (warnedNames.has(name) || name in options.lookup) {
        continue;
      }

      warnedNames.add(name);

      if (isReservedRuntimeMcpEnvVarName(name)) {
        console.warn(
          `[resolveBuiltInMcpServers] Custom MCP '${options.serverName}' ${options.field}: ` +
            `\${${name}} was NOT substituted because the name is a reserved ` +
            `Roomote runtime name. Define your own deployment environment ` +
            `variable under a different name and reference that instead; ` +
            `the reference was replaced with ` +
            `'${REFUSED_ENV_REFERENCE_PLACEHOLDER}'.`,
        );
      } else {
        console.warn(
          `[resolveBuiltInMcpServers] Custom MCP '${options.serverName}' ${options.field}: ` +
            `\${${name}} is not defined in the task environment; the literal ` +
            `reference was passed through unchanged.`,
        );
      }
    }
  }
}

function resolveConfigValues(
  values: Record<string, string> | undefined,
  lookup: Record<string, string>,
  context: { serverName: string; field: 'env' | 'headers' },
): Record<string, string> | undefined {
  if (!values) {
    return undefined;
  }

  warnUnresolvableConfigReferences({
    serverName: context.serverName,
    field: context.field,
    values,
    lookup,
  });

  const redacted = redactEnvVarReferences(
    values,
    (name) => !(name in lookup) && isReservedRuntimeMcpEnvVarName(name),
    REFUSED_ENV_REFERENCE_PLACEHOLDER,
  );

  return substituteEnvVars(redacted, lookup);
}

function buildIntegrationProxyMap(): Map<string, IntegrationProxyConfig> {
  const integrationConfigs: IntegrationProxyConfig[] = [
    {
      id: HTTP_INTEGRATIONS_MCP_ID,
      name: 'HTTP integrations',
      proxyPath: HTTP_INTEGRATIONS_MCP_PATH,
    },
  ];

  for (const integration of MCP_INTEGRATIONS.filter(
    (candidate) => !isCredentialOnlyMcpIntegration(candidate),
  )) {
    const upstreamUrl = getMcpIntegrationUpstreamUrl(integration);
    const upstream = upstreamUrl ? parseUrl(upstreamUrl) : null;

    integrationConfigs.push({
      id: integration.id,
      name: integration.name,
      proxyPath: `/api/mcp/${integration.id}`,
      ...(upstream
        ? {
            upstreamOrigin: upstream.origin,
            upstreamPath: upstream.pathname,
          }
        : {}),
    });
  }

  return new Map(
    integrationConfigs.map((integration) => [integration.id, integration]),
  );
}

const INTEGRATION_PROXY_MAP = buildIntegrationProxyMap();

export interface IntegrationMcpOptions {
  userMcpServers?: Record<string, UserMcpServerConfig>;
}

function normalizeApiBaseUrl(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }

  const trimmed = raw.trim();

  if (!trimmed) {
    return undefined;
  }

  return trimmed.replace(/\/+$/, '');
}

function resolveApiBaseUrl(
  taskEnv: Record<string, string> | undefined,
): string | undefined {
  return (
    normalizeApiBaseUrl(process.env.TRPC_URL) ??
    normalizeApiBaseUrl(taskEnv?.R_APP_URL)
  );
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function parseCustomMcpProxyPath(url: string): string | null {
  if (url.startsWith(CUSTOM_MCP_PROXY_PATH_PREFIX)) {
    return url;
  }

  const parsed = parseUrl(url);

  if (parsed?.pathname.startsWith(CUSTOM_MCP_PROXY_PATH_PREFIX)) {
    return parsed.pathname;
  }

  return null;
}

function isExpectedProxyUrl(url: string, proxyPath: string): boolean {
  if (url === proxyPath) {
    return true;
  }

  const parsed = parseUrl(url);
  return parsed?.pathname === proxyPath;
}

function isRawUpstreamUrl(
  url: string,
  upstreamOrigin: string,
  upstreamPath: string,
): boolean {
  const parsed = parseUrl(url);

  if (!parsed) {
    return false;
  }

  return parsed.origin === upstreamOrigin && parsed.pathname === upstreamPath;
}

function withTaskRunTokenAuthHeader(
  headers: Record<string, string> | undefined,
  cloudToken: string,
): Record<string, string> {
  const rewrittenHeaders = { ...(headers ?? {}) };

  for (const headerName of Object.keys(rewrittenHeaders)) {
    if (headerName.toLowerCase() === 'authorization') {
      delete rewrittenHeaders[headerName];
    }
  }

  rewrittenHeaders.Authorization = `Bearer ${cloudToken}`;
  return rewrittenHeaders;
}

function withPreviewProxyBypassHeader(
  headers: Record<string, string>,
  taskEnv: Record<string, string> | undefined,
): Record<string, string> {
  const bypassHeaderName = taskEnv?.ROOMOTE_AUTH_BYPASS_HEADER_NAME;
  const bypassHeaderValue = taskEnv?.ROOMOTE_AUTH_BYPASS_VALUE;

  if (!bypassHeaderName || !bypassHeaderValue) {
    return headers;
  }

  return {
    ...headers,
    [bypassHeaderName]: bypassHeaderValue,
  };
}

export function resolveBuiltInMcpServers(
  taskEnv?: Record<string, string>,
  integrations?: IntegrationMcpOptions,
  environmentMcpServers?: EnvironmentMcpServers,
  operatorEnvVars?: Record<string, string>,
  deploymentMcpServers?: EnvironmentMcpServers,
): Record<string, McpServerConfig> {
  const stdioEnvExtras: Record<string, string> = {};

  for (const key of ['MISE_DATA_DIR', 'MISE_CACHE_DIR']) {
    if (process.env[key]) {
      stdioEnvExtras[key] = process.env[key]!;
    }
  }

  const roomoteEnvKeys = [
    'ROOMOTE_CLOUD_TOKEN',
    'R_APP_URL',
    'ROOMOTE_PLATFORM_API_URL',
    'ROOMOTE_WORKSPACE_PATH',
    'ROOMOTE_TASK_ID',
    'ROOMOTE_AUTH_BYPASS_HEADER_NAME',
    'ROOMOTE_AUTH_BYPASS_VALUE',
    'ROOMOTE_TASK_TYPE',
    'ROOMOTE_AUTOMATION_TASK',
    'ROOMOTE_ON_DEMAND_REPOSITORIES',
    'ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE',
    'ROOMOTE_SLACK_CHANNEL',
    'ROOMOTE_SLACK_THREAD_TS',
    'ROOMOTE_COMMUNICATION_PROVIDER',
    'ROOMOTE_COMMUNICATION_CHANNEL_ID',
    'ROOMOTE_COMMUNICATION_THREAD_ID',
  ] as const;

  const roomoteEnv: Record<string, string> = {};

  for (const key of roomoteEnvKeys) {
    if (taskEnv?.[key]) {
      roomoteEnv[key] = taskEnv[key];
    }
  }

  const resolvedMcps: Record<string, McpServerConfig> = {};

  const brainAvailable = Boolean(
    integrations?.userMcpServers?.[BRAIN_MCP_ID]?.url,
  );

  for (const [name, config] of Object.entries(BUILT_IN_MCPS)) {
    if (config.type === 'stdio') {
      const extraEnv =
        name === 'roomote'
          ? {
              ...stdioEnvExtras,
              ...roomoteEnv,
              ...(brainAvailable ? { ROOMOTE_BRAIN_AVAILABLE: 'true' } : {}),
              ...config.env,
            }
          : { ...stdioEnvExtras, ...config.env };

      resolvedMcps[name] = { ...config, env: extraEnv };
    } else {
      resolvedMcps[name] = config;
    }
  }

  if (integrations?.userMcpServers) {
    for (const [name, config] of Object.entries(integrations.userMcpServers)) {
      if (
        name === HTTP_INTEGRATIONS_MCP_ID &&
        (Object.hasOwn(environmentMcpServers ?? {}, name) ||
          Object.hasOwn(deploymentMcpServers ?? {}, name))
      ) {
        console.warn(
          `[resolveBuiltInMcpServers] Skipping HTTP integrations broker: preserving operator MCP '${HTTP_INTEGRATIONS_MCP_ID}'. Rename the operator server to receive both.`,
        );
        continue;
      }

      if (!config.url) {
        continue;
      }

      if (
        name === BRAIN_MCP_ID &&
        isExpectedProxyUrl(config.url, BRAIN_PROXY_PATH)
      ) {
        const apiUrl = resolveApiBaseUrl(taskEnv);
        const cloudToken = taskEnv?.ROOMOTE_CLOUD_TOKEN;

        if (!apiUrl || !cloudToken) {
          console.warn(
            `[resolveBuiltInMcpServers] Skipping Brain MCP: missing API base URL or ROOMOTE_CLOUD_TOKEN in task env`,
          );
          continue;
        }

        resolvedMcps[name] = {
          type: 'streamable-http',
          url: `${apiUrl}${BRAIN_PROXY_PATH}`,
          headers: withPreviewProxyBypassHeader(
            withTaskRunTokenAuthHeader(config.headers, cloudToken),
            taskEnv,
          ),
        };
        continue;
      }

      const integrationProxy = INTEGRATION_PROXY_MAP.get(name);

      if (integrationProxy) {
        if (
          integrationProxy.upstreamOrigin &&
          integrationProxy.upstreamPath &&
          isRawUpstreamUrl(
            config.url,
            integrationProxy.upstreamOrigin,
            integrationProxy.upstreamPath,
          )
        ) {
          console.warn(
            `[resolveBuiltInMcpServers] Skipping ${integrationProxy.name} MCP: raw upstream URL is not allowed (${config.url})`,
          );
          continue;
        }

        if (!isExpectedProxyUrl(config.url, integrationProxy.proxyPath)) {
          console.warn(
            `[resolveBuiltInMcpServers] Skipping ${integrationProxy.name} MCP: expected proxy path '${integrationProxy.proxyPath}' but received '${config.url}'`,
          );
          continue;
        }

        const apiUrl = resolveApiBaseUrl(taskEnv);
        const cloudToken = taskEnv?.ROOMOTE_CLOUD_TOKEN;

        if (!apiUrl || !cloudToken) {
          console.warn(
            `[resolveBuiltInMcpServers] Skipping ${integrationProxy.name} MCP: missing API base URL or ROOMOTE_CLOUD_TOKEN in task env`,
          );
          continue;
        }

        resolvedMcps[name] = {
          type: 'streamable-http',
          url: `${apiUrl}${integrationProxy.proxyPath}`,
          ...(name === HTTP_INTEGRATIONS_MCP_ID
            ? { roomoteManaged: HTTP_INTEGRATIONS_BROKER }
            : {}),
          headers: withPreviewProxyBypassHeader(
            withTaskRunTokenAuthHeader(config.headers, cloudToken),
            taskEnv,
          ),
        };
        continue;
      }

      const customProxyPath = parseCustomMcpProxyPath(config.url);

      if (customProxyPath) {
        const apiUrl = resolveApiBaseUrl(taskEnv);
        const cloudToken = taskEnv?.ROOMOTE_CLOUD_TOKEN;

        if (!apiUrl || !cloudToken) {
          console.warn(
            `[resolveBuiltInMcpServers] Skipping custom MCP '${name}': missing API base URL or ROOMOTE_CLOUD_TOKEN in task env`,
          );
          continue;
        }

        resolvedMcps[name] = {
          type: 'streamable-http',
          url: `${apiUrl}${customProxyPath}`,
          headers: withPreviewProxyBypassHeader(
            withTaskRunTokenAuthHeader(config.headers, cloudToken),
            taskEnv,
          ),
        };
        continue;
      }

      resolvedMcps[name] = {
        type: 'streamable-http',
        url: config.url,
        headers: config.headers,
      };
    }
  }

  const apiUrl = resolveApiBaseUrl(taskEnv);
  const cloudToken = taskEnv?.ROOMOTE_CLOUD_TOKEN;
  if (apiUrl && cloudToken) {
    resolvedMcps.github = {
      type: 'streamable-http',
      url: `${apiUrl}/api/mcp-routing/github`,
      headers: withPreviewProxyBypassHeader(
        withTaskRunTokenAuthHeader(undefined, cloudToken),
        taskEnv,
      ),
    };
  }

  const substitutionLookup = buildMcpSubstitutionLookup(
    taskEnv,
    operatorEnvVars,
  );

  const mergeOperatorMcpServers = (
    servers: EnvironmentMcpServers | undefined,
    source: 'environment' | 'deployment',
  ) => {
    if (!servers) {
      return;
    }

    for (const [name, config] of Object.entries(servers)) {
      if (resolvedMcps[name]) {
        console.warn(
          `[resolveBuiltInMcpServers] Skipping ${source} custom MCP '${name}': name conflicts with an existing MCP server`,
        );
        continue;
      }

      if ('command' in config) {
        resolvedMcps[name] = {
          type: 'stdio',
          command: config.command,
          args: config.args,
          env: {
            ...stdioEnvExtras,
            ...resolveConfigValues(config.env, substitutionLookup, {
              serverName: name,
              field: 'env',
            }),
          },
        };
      } else {
        resolvedMcps[name] = {
          type: 'streamable-http',
          url: config.url,
          headers: resolveConfigValues(config.headers, substitutionLookup, {
            serverName: name,
            field: 'headers',
          }),
        };
      }
    }
  };

  mergeOperatorMcpServers(environmentMcpServers, 'environment');
  mergeOperatorMcpServers(deploymentMcpServers, 'deployment');

  return resolvedMcps;
}
