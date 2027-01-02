import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { sdk } from '@roomote/sdk/client';
import {
  INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
  describeIntegrationToolAutoAbsentDenial,
  toIntegrationToolUserRequest,
  type TaskIntegrationToolApprovals,
} from '@roomote/types';

import { parseDirectMcpConfig } from './mcp-config';

import type { OpenCodeServerClient } from './client';
import type { OpenCodeToolPart } from './types';

const TOOL_APPROVAL_POLL_MS = 1_500;
const AUTO_SERVER_TOOL_LIST_TIMEOUT_MS = 15_000;

type TaskToolApprovalApi = Pick<typeof sdk.toolApprovals, 'request' | 'status'>;

interface TaskToolApprovalAsk {
  requestId: string;
  sessionId: string;
  permission: string;
  messageId?: string;
  callId?: string;
}

export async function fetchTaskToolApprovals(logger: {
  warn: (message: string) => void;
}): Promise<TaskIntegrationToolApprovals | undefined> {
  try {
    const { toolApprovals } = await sdk.mcpConnections.getTaskToolApprovals();
    return toolApprovals ?? undefined;
  } catch (error) {
    logger.warn(
      `Could not load tool approval rules; gated tools will be refused: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return undefined;
  }
}

const sanitizeNativeKeyPart = (value: string) =>
  value.replace(/[^a-zA-Z0-9_-]/g, '_');

async function listServerToolNames(server: {
  url: string;
  headers: Record<string, string>;
}): Promise<string[]> {
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: server.headers },
  });
  const client = new Client({ name: 'roomote-task', version: '1.0.0' });
  await client.connect(transport);
  try {
    const result = await client.listTools(undefined, {
      timeout: AUTO_SERVER_TOOL_LIST_TIMEOUT_MS,
    });
    return result.tools.map((tool) => tool.name);
  } finally {
    await client.close().catch(() => undefined);
  }
}

export async function resolveTaskToolsForAsks(input: {
  mcpServers: Record<string, unknown>;
  approvals: Pick<TaskIntegrationToolApprovals, 'tools' | 'autoServers'>;
  logger: { warn: (message: string) => void };
  listToolNames?: typeof listServerToolNames;
}): Promise<TaskIntegrationToolApprovals['tools']> {
  const listToolNames = input.listToolNames ?? listServerToolNames;
  const candidates = new Map<
    string,
    { integrationId: string; toolName: string }[]
  >();
  const add = (
    key: string,
    tool: { integrationId: string; toolName: string },
  ) => {
    const known = candidates.get(key) ?? [];
    if (
      !known.some(
        (entry) =>
          entry.integrationId === tool.integrationId &&
          entry.toolName === tool.toolName,
      )
    ) {
      candidates.set(key, [...known, tool]);
    }
  };
  for (const [key, tool] of Object.entries(input.approvals.tools))
    add(key, tool);
  await Promise.all(
    input.approvals.autoServers.map(async (serverName) => {
      const config = parseDirectMcpConfig(input.mcpServers[serverName]);
      if (config?.type !== 'streamable-http') return;
      let names: string[];
      try {
        names = await listToolNames(config);
      } catch (error) {
        input.logger.warn(
          `Could not list ${serverName} tools for Auto mode; its asks will be refused: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      for (const name of names) {
        add(
          `${sanitizeNativeKeyPart(serverName)}_${sanitizeNativeKeyPart(name)}`,
          { integrationId: serverName, toolName: name },
        );
      }
    }),
  );
  const tools: TaskIntegrationToolApprovals['tools'] = {};
  for (const [key, entries] of candidates) {
    if (entries.length === 1) {
      tools[key] = entries[0]!;
    } else {
      input.logger.warn(
        `Native key ${key} is shared by ${entries
          .map((entry) => `${entry.integrationId}/${entry.toolName}`)
          .join(', ')}; asks for it will be refused.`,
      );
    }
  }
  return tools;
}

export function createTaskToolApprovalRelay(options: {
  tools: TaskIntegrationToolApprovals['tools'];
  client: Pick<OpenCodeServerClient, 'message' | 'replyPermission'>;
  logger: { warn: (message: string) => void };
  signal: AbortSignal;
  getUserRequest?: () => string | undefined;
  api?: TaskToolApprovalApi;
  pollMs?: number;
  onPendingCountChange?: (pending: number) => void;
}) {
  const api = options.api ?? sdk.toolApprovals;
  const pollMs = options.pollMs ?? TOOL_APPROVAL_POLL_MS;
  const handled = new Set<string>();
  let pending = 0;

  const reply = (
    ask: TaskToolApprovalAsk,
    response: 'once' | 'reject',
    message?: string,
  ) =>
    options.client.replyPermission({
      requestId: ask.requestId,
      reply: response,
      message,
      signal: options.signal,
    });

  const fetchCallArgs = async (ask: TaskToolApprovalAsk): Promise<unknown> => {
    if (!ask.messageId || !ask.callId) return undefined;
    const message = await options.client.message({
      sessionId: ask.sessionId,
      messageId: ask.messageId,
      signal: options.signal,
    });
    const part = message.parts.find(
      (candidate) =>
        candidate.type === 'tool' &&
        (candidate as OpenCodeToolPart).callID === ask.callId,
    ) as OpenCodeToolPart | undefined;
    return part?.state?.input;
  };

  const decide = async (ask: TaskToolApprovalAsk): Promise<void> => {
    const tool = options.tools[ask.permission];
    if (!tool) {
      await reply(
        ask,
        'reject',
        'This tool call could not be matched to a tool approval policy; the call was not run.',
      );
      return;
    }
    const userRequest = toIntegrationToolUserRequest(
      options.getUserRequest?.(),
    );
    const result = await api.request({
      ...tool,
      nativeRequestId: ask.requestId,
      args: await fetchCallArgs(ask),
      ...(userRequest ? { userRequest } : {}),
    });
    if (result.outcome === 'not_required' || result.outcome === 'approved') {
      await reply(ask, 'once');
      return;
    }
    if (result.outcome === 'denied') {
      await reply(
        ask,
        'reject',
        describeIntegrationToolAutoAbsentDenial(result.reason),
      );
      return;
    }
    if (result.outcome === 'paused') {
      await reply(ask, 'reject', INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE);
      return;
    }
    if (result.outcome === 'unavailable') {
      await reply(
        ask,
        'reject',
        'This tool needs approval, and this task has nobody who can approve it; the call was not run.',
      );
      return;
    }
    for (;;) {
      if (options.signal.aborted) return;
      const { status } = await api.status(result.approvalId);
      if (status === 'approved') {
        await reply(ask, 'once');
        return;
      }
      if (status === 'expired') {
        await reply(
          ask,
          'reject',
          'The requester did not answer in time; the tool call was not run.',
        );
        return;
      }
      if (status !== 'pending') {
        await reply(ask, 'reject', 'The requester rejected this tool call.');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  };

  const handleAsk = (ask: TaskToolApprovalAsk): void => {
    if (handled.has(ask.requestId)) return;
    handled.add(ask.requestId);
    options.onPendingCountChange?.(++pending);
    void decide(ask)
      .catch(async (error) => {
        options.logger.warn(
          `Tool approval relay failed for ${ask.permission}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        await reply(
          ask,
          'reject',
          'The approval for this tool call could not be completed.',
        ).catch(() => undefined);
      })
      .finally(() => options.onPendingCountChange?.(--pending));
  };

  return { handleAsk };
}
