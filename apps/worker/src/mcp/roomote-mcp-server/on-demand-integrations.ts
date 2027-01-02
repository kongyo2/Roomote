import { readFileSync } from 'node:fs';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  formatErrorForLog,
  formatSingleLineLog,
  getIntegrationToolLookupUnavailableGuidance,
  INTEGRATION_TOOL_LOOKUP_NO_EXPOSED_TOOLS_GUIDANCE,
  INTEGRATION_TOOL_LOOKUP_NO_MATCH_GUIDANCE,
  INTEGRATION_TOOL_LOOKUP_PARTIALLY_UNAVAILABLE_GUIDANCE,
  INTEGRATION_TOOL_LOOKUP_TRUNCATED_GUIDANCE,
  matchIntegrationTools,
  parseMcpToolResult,
} from '@roomote/types';
import { z } from 'zod';

import { errorResult, jsonResult } from './tool-result.js';
import type { ToolResult } from './types.js';

export const ON_DEMAND_MCP_CATALOG_PATH_ENV_VAR =
  'ROOMOTE_ON_DEMAND_MCP_CATALOG_PATH';

const onDemandMcpServerSchema = z.object({
  name: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  note: z.string().optional(),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
});

const onDemandMcpCatalogSchema = z.object({
  servers: z.array(onDemandMcpServerSchema),
});

type OnDemandMcpServer = z.infer<typeof onDemandMcpServerSchema>;
export type OnDemandMcpCatalog = z.infer<typeof onDemandMcpCatalogSchema>;

type OnDemandMcpTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
};

const ON_DEMAND_MCP_LIST_TIMEOUT_MS = 30_000;
const ON_DEMAND_MCP_CALL_TIMEOUT_MS = 120_000;

export function shouldRegisterOnDemandIntegrationTools(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(env[ON_DEMAND_MCP_CATALOG_PATH_ENV_VAR]?.trim());
}

export function loadOnDemandMcpCatalog(
  env: NodeJS.ProcessEnv = process.env,
): OnDemandMcpCatalog {
  const path = env[ON_DEMAND_MCP_CATALOG_PATH_ENV_VAR]?.trim();
  if (!path) return { servers: [] };
  return onDemandMcpCatalogSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

async function withMcpClient<T>(
  server: OnDemandMcpServer,
  timeoutMs: number,
  fn: (client: Client, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: server.headers ?? {} },
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        signal: init?.signal
          ? AbortSignal.any([controller.signal, init.signal])
          : controller.signal,
      }),
  });
  const client = new Client({ name: 'roomote-task', version: '1.0.0' });
  const timeout = setTimeout(() => {
    controller.abort(new Error(`MCP operation timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    await client.connect(transport, {
      signal: controller.signal,
      timeout: timeoutMs,
    });
    return await fn(client, controller.signal);
  } finally {
    clearTimeout(timeout);
    await client.close().catch(() => undefined);
  }
}

const toolListCache = new Map<string, Promise<OnDemandMcpTool[]>>();

function listOnDemandMcpTools(
  server: OnDemandMcpServer,
): Promise<OnDemandMcpTool[]> {
  const cached = toolListCache.get(server.name);
  if (cached) return cached;
  const listing = withMcpClient(
    server,
    ON_DEMAND_MCP_LIST_TIMEOUT_MS,
    async (client, signal) => {
      const result = await client.listTools(undefined, {
        timeout: ON_DEMAND_MCP_LIST_TIMEOUT_MS,
        signal,
      });
      return result.tools.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      }));
    },
  ).catch((error: unknown) => {
    toolListCache.delete(server.name);
    throw error;
  });
  toolListCache.set(server.name, listing);
  return listing;
}

export async function findOnDemandIntegrationTools(
  catalog: OnDemandMcpCatalog,
  params: {
    integrationId?: string;
    toolName?: string;
    query?: string;
    limit?: number;
  },
  listTools: (
    server: OnDemandMcpServer,
  ) => Promise<OnDemandMcpTool[]> = listOnDemandMcpTools,
): Promise<ToolResult> {
  const scoped = params.integrationId
    ? catalog.servers.filter((server) => server.name === params.integrationId)
    : catalog.servers;
  if (params.integrationId && scoped.length === 0) {
    return errorResult(
      `No on-demand integration with id "${params.integrationId}" is attached to this task.`,
      { availableIntegrations: catalog.servers.map((server) => server.name) },
    );
  }
  const listings = await Promise.allSettled(
    scoped.map((server) => listTools(server)),
  );
  const unavailable: string[] = [];
  const candidates = listings.flatMap((listing, index) => {
    const server = scoped[index]!;
    if (listing.status === 'rejected') {
      unavailable.push(server.name);
      console.warn(
        formatSingleLineLog(
          '[Roomote MCP] On-demand integration tool listing failed.',
          {
            integrationId: server.name,
            error: formatErrorForLog(listing.reason),
          },
        ),
      );
      return [];
    }
    return listing.value.map((tool) => ({
      integrationId: server.name,
      ...tool,
    }));
  });
  const { tools, truncated, availableToolCount } = matchIntegrationTools(
    candidates,
    params,
  );
  const emptyReason =
    tools.length === 0
      ? unavailable.length > 0 && availableToolCount > 0
        ? 'partial_integration_unavailable'
        : unavailable.length > 0
          ? 'integration_unavailable'
          : availableToolCount > 0
            ? 'no_filter_match'
            : 'no_exposed_tools'
      : undefined;
  if (tools.length === 0) {
    console.warn(
      formatSingleLineLog(
        '[Roomote MCP] On-demand integration lookup returned no tools.',
        {
          integrationId: params.integrationId,
          toolName: params.toolName,
          queryTermCount: params.query?.trim().split(/\s+/u).length ?? 0,
          catalogIntegrationCount: catalog.servers.length,
          scopedIntegrationCount: scoped.length,
          availableToolCount,
          emptyReason,
          unavailableIntegrations: unavailable,
        },
      ),
    );
  }
  const integrationNotes = Object.fromEntries(
    scoped.flatMap((server) =>
      server.note ? [[server.name, server.note] as const] : [],
    ),
  );
  return jsonResult({
    success: true,
    tools,
    availableToolCount,
    ...(Object.keys(integrationNotes).length > 0 ? { integrationNotes } : {}),
    ...(emptyReason ? { emptyReason } : {}),
    ...(truncated
      ? { guidance: INTEGRATION_TOOL_LOOKUP_TRUNCATED_GUIDANCE }
      : emptyReason === 'no_filter_match'
        ? { guidance: INTEGRATION_TOOL_LOOKUP_NO_MATCH_GUIDANCE }
        : emptyReason === 'no_exposed_tools'
          ? { guidance: INTEGRATION_TOOL_LOOKUP_NO_EXPOSED_TOOLS_GUIDANCE }
          : emptyReason === 'partial_integration_unavailable'
            ? {
                guidance:
                  INTEGRATION_TOOL_LOOKUP_PARTIALLY_UNAVAILABLE_GUIDANCE,
              }
            : emptyReason === 'integration_unavailable'
              ? {
                  guidance:
                    getIntegrationToolLookupUnavailableGuidance(unavailable),
                }
              : {}),
    ...(unavailable.length > 0 ? { unavailableIntegrations: unavailable } : {}),
  });
}

export async function callOnDemandIntegrationTool(
  catalog: OnDemandMcpCatalog,
  params: {
    integrationId: string;
    toolName: string;
    args?: Record<string, unknown>;
  },
  callTool: (
    server: OnDemandMcpServer,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<ToolResult> = callOnDemandMcpTool,
): Promise<ToolResult> {
  const server = catalog.servers.find(
    (candidate) => candidate.name === params.integrationId,
  );
  if (!server) {
    return errorResult(
      `No on-demand integration with id "${params.integrationId}" is attached to this task.`,
      { availableIntegrations: catalog.servers.map((entry) => entry.name) },
    );
  }
  try {
    return await callTool(server, params.toolName, params.args ?? {});
  } catch (error) {
    return errorResult(
      `${server.displayName} tool ${params.toolName} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function callOnDemandMcpTool(
  server: OnDemandMcpServer,
  toolName: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return withMcpClient(
    server,
    ON_DEMAND_MCP_CALL_TIMEOUT_MS,
    async (client, signal) => {
      const result = await client.callTool(
        { name: toolName, arguments: args },
        undefined,
        { timeout: ON_DEMAND_MCP_CALL_TIMEOUT_MS, signal },
      );
      return parseMcpToolResult(result).result as ToolResult;
    },
  );
}
