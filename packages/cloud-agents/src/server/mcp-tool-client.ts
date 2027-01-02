import { parseMcpToolResult } from '@roomote/types';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export function isMcpAuthenticationError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    const message = cause.message.toLowerCase();
    if (
      cause instanceof UnauthorizedError ||
      (cause instanceof StreamableHTTPError && cause.code === 401) ||
      message.includes('invalid_token') ||
      message.includes('invalid access token') ||
      message.includes('expired access token')
    )
      return true;
    cause = cause.cause;
  }
  return false;
}

export class McpToolCallError extends Error {
  readonly upstreamText!: string | null;

  constructor(upstreamText: string | null = null) {
    super('MCP tool reported an error (isError: true).');
    this.name = 'McpToolCallError';
    Object.defineProperty(this, 'upstreamText', {
      value: upstreamText,
      enumerable: false,
    });
  }
}

async function createCancellableMcpClient(options: {
  url: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}) {
  const [{ createMCPClient }, { StreamableHTTPClientTransport }] =
    await Promise.all([
      import('@ai-sdk/mcp'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    ]);
  const signal = options.signal;
  signal?.throwIfAborted();
  const transport = new StreamableHTTPClientTransport(new URL(options.url), {
    requestInit: { headers: options.headers },
    ...(signal
      ? {
          fetch: (url: string | URL, init?: RequestInit) =>
            fetch(url, {
              ...init,
              signal: init?.signal
                ? AbortSignal.any([signal, init.signal])
                : signal,
            }),
        }
      : {}),
  });

  return createMCPClient({ transport });
}

export type McpToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
};

async function listAllToolDefinitions(
  client: Awaited<ReturnType<typeof createCancellableMcpClient>>,
  signal?: AbortSignal,
) {
  const definitions = await client.listTools({ options: { signal } });
  const seenCursors = new Set<string>();
  let cursor = definitions.nextCursor;
  while (cursor) {
    if (seenCursors.has(cursor) || seenCursors.size >= 100) {
      throw new Error('MCP tool catalog pagination did not terminate.');
    }
    seenCursors.add(cursor);
    const page = await client.listTools({
      params: { cursor },
      options: { signal },
    });
    definitions.tools.push(...page.tools);
    cursor = page.nextCursor;
  }
  return { ...definitions, nextCursor: undefined };
}

export async function listMcpTools(options: {
  url: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<McpToolDefinition[]> {
  const client = await createCancellableMcpClient(options);

  try {
    const definitions = await listAllToolDefinitions(client, options.signal);
    return definitions.tools.map((definition) => ({
      name: definition.name,
      ...(definition.description
        ? { description: definition.description }
        : {}),
      ...(definition.inputSchema
        ? { inputSchema: definition.inputSchema }
        : {}),
      ...(definition.annotations
        ? { annotations: definition.annotations }
        : {}),
    }));
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function extractMcpToolResultPayload(result: unknown): unknown | null {
  const parsed = parseMcpToolResult(result);
  if (parsed.isError) {
    throw new McpToolCallError(parsed.errorText);
  }
  return parsed.payload;
}

export async function callMcpTool(options: {
  url: string;
  headers?: Record<string, string>;
  toolName: string;
  args?: Record<string, unknown>;
  toolCallId?: string;
  signal?: AbortSignal;
}): Promise<unknown | null> {
  const client = await createCancellableMcpClient(options);

  try {
    const definitions = await listAllToolDefinitions(client, options.signal);
    const toolDefinition = definitions.tools.find(
      (tool) => tool.name === options.toolName,
    );

    if (!toolDefinition) {
      return null;
    }

    const tools = client.toolsFromDefinitions(definitions);
    const tool = tools[options.toolName];

    if (!tool?.execute) {
      return null;
    }

    const result = await tool.execute(options.args ?? {}, {
      abortSignal: options.signal,
      toolCallId: options.toolCallId ?? `mcp-tool-call:${options.toolName}`,
      messages: [],
    });
    return extractMcpToolResultPayload(result);
  } finally {
    await client.close().catch(() => undefined);
  }
}
