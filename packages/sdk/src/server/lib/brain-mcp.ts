export type BrainToolConnection = { baseUrl: string; token: string };

export type BrainToolResponse = {
  status: number;
  ok: boolean;
  body: string;
};

export async function postBrainToolCall(
  connection: BrainToolConnection,
  tool: string,
  args: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<BrainToolResponse> {
  const response = await fetch(`${connection.baseUrl.replace(/\/$/, '')}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${connection.token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
    ...(options.timeoutMs
      ? { signal: AbortSignal.timeout(options.timeoutMs) }
      : {}),
  });
  const body = await response.text();

  return { status: response.status, ok: response.ok, body };
}

export function parseBrainJsonRpcBody(body: string): unknown {
  const trimmed = body.trim();
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter((line) => line && line !== '[DONE]');

  if (dataLines.length === 0) {
    return JSON.parse(trimmed);
  }

  const events = dataLines.map((line) => JSON.parse(line) as unknown);

  return events.at(-1);
}

export function parseBrainToolPayloads(
  body: string,
  tool = 'tool call',
): unknown[] {
  const envelope = parseBrainJsonRpcBody(body) as {
    error?: { message?: string };
    result?: {
      isError?: boolean;
      structuredContent?: unknown;
      content?: Array<{ type?: string; text?: string }>;
    };
  };

  if (envelope.error) {
    throw new Error(
      `gbrain ${tool} failed: ${envelope.error.message ?? 'JSON-RPC error'}`,
    );
  }

  if (envelope.result?.isError) {
    const detail = envelope.result.content
      ?.map((item) => item.text)
      .filter(Boolean)
      .join(' ');

    throw new Error(`gbrain ${tool} failed: ${detail ?? 'tool error'}`);
  }

  return [
    envelope.result?.structuredContent,
    ...(envelope.result?.content
      ?.filter((item) => item.type === 'text' && item.text)
      .map((item) => {
        try {
          return JSON.parse(item.text!) as unknown;
        } catch {
          return item.text;
        }
      }) ?? []),
  ].filter((payload) => payload !== undefined);
}

export async function callBrainTool(
  connection: BrainToolConnection,
  tool: string,
  args: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<unknown[]> {
  const response = await postBrainToolCall(connection, tool, args, options);

  if (!response.ok) {
    throw new Error(
      `gbrain ${tool} failed: ${response.status} ${response.body.slice(0, 300)}`,
    );
  }

  return parseBrainToolPayloads(response.body, tool);
}
