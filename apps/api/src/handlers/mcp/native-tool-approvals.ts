import {
  claimProxyTaskToolCall,
  describeProxyToolApprovalBlock,
  resolveProxyToolApprovalBlock,
  resolveProxyToolApprovalBlocks,
  readFastConversationIdHeader,
  shadowProxyToolCall,
  type ProxyToolApprovals,
} from './tool-approval-enforcement';
import {
  getJsonRpcMethod,
  getJsonRpcRequestId,
  getToolCallName,
  jsonRpcErrorResponse,
  resolveRunTokenTaskId,
  resolveTaskOrSessionUserIdOrNull,
  type McpAuthContext,
} from './proxy-utils';
import { decideUnaskedTaskToolCall } from './unasked-task-tool-call';

interface NativeToolApprovalGuard {
  checkCall(body: unknown): Promise<Response | null>;
  filterToolsList(body: unknown, response: Response): Promise<Response>;
}

const NOOP_GUARD: NativeToolApprovalGuard = {
  checkCall: async () => null,
  filterToolsList: async (_body, response) => response,
};

export async function readNativeMcpRequestBody(
  request: Request,
): Promise<unknown> {
  if (request.method !== 'POST') return undefined;

  try {
    return await request.clone().json();
  } catch {
    return undefined;
  }
}

export async function resolveNativeToolApprovalGuard(input: {
  auth: McpAuthContext;
  integrationId: string;
  requestHeaders?: Headers;
  requestSignal?: AbortSignal;
}): Promise<NativeToolApprovalGuard> {
  const approvals = await resolveProxyToolApprovalBlocks({
    integrationId: input.integrationId,
    tokenType: input.auth.tokenType,
    resolveActingUserId: () => resolveTaskOrSessionUserIdOrNull(input.auth),
    resolveTaskId: () => resolveRunTokenTaskId(input.auth),
    requestHeaders: input.requestHeaders,
  });

  const inert =
    approvals.blocks.size === 0 &&
    !approvals.defaultBlock &&
    !approvals.shadowDefaultTools;
  return inert ? NOOP_GUARD : new NativeGuard(input, approvals);
}

class NativeGuard implements NativeToolApprovalGuard {
  constructor(
    private readonly input: {
      auth: McpAuthContext;
      integrationId: string;
      requestHeaders?: Headers;
      requestSignal?: AbortSignal;
    },
    private readonly approvals: ProxyToolApprovals,
  ) {}

  async checkCall(body: unknown): Promise<Response | null> {
    if (Array.isArray(body)) {
      return jsonRpcErrorResponse(
        400,
        -32600,
        'Batch JSON-RPC requests are not allowed on this endpoint',
      );
    }

    const toolName = getToolCallName(body);
    if (!toolName) return null;

    const args = (body as { params?: { arguments?: unknown } }).params
      ?.arguments;
    const taskId = await resolveRunTokenTaskId(this.input.auth);
    shadowProxyToolCall(this.approvals, {
      integrationId: this.input.integrationId,
      toolName,
      args,
      userId: this.input.auth.userId ?? null,
      taskId,
      fastConversationId: this.input.requestHeaders
        ? readFastConversationIdHeader(this.input.requestHeaders)
        : null,
    });

    const block = resolveProxyToolApprovalBlock(this.approvals, toolName);
    if (!block || block === 'allow') return null;

    let message = describeProxyToolApprovalBlock(toolName, block);
    if (block === 'needs_approval') {
      try {
        const approved = await claimProxyTaskToolCall({
          taskId,
          integrationId: this.input.integrationId,
          toolName,
          args,
        });
        if (approved) return null;
        const decision = await decideUnaskedTaskToolCall({
          runId: this.input.auth.runId,
          taskId,
          integrationId: this.input.integrationId,
          toolName,
          args,
          resolveActingUserId: () =>
            resolveTaskOrSessionUserIdOrNull(this.input.auth),
          signal: this.input.requestSignal,
        });
        if (decision.allowed) return null;
        message = decision.message;
      } catch {
        // Fail closed when the approval cannot be read, asked for, or consumed.
      }
    }

    return jsonRpcErrorResponse(
      403,
      -32000,
      message,
      getJsonRpcRequestId(body),
    );
  }

  async filterToolsList(body: unknown, response: Response): Promise<Response> {
    if (
      getJsonRpcMethod(body) !== 'tools/list' ||
      !response.ok ||
      !response.headers.get('content-type')?.includes('application/json')
    ) {
      return response;
    }

    let payload: unknown;
    try {
      payload = await response.clone().json();
    } catch {
      return response;
    }

    if (!payload || typeof payload !== 'object' || !('result' in payload)) {
      return response;
    }

    const result = (payload as { result?: unknown }).result;
    if (!result || typeof result !== 'object') return response;

    const tools = (result as { tools?: unknown }).tools;
    if (!Array.isArray(tools)) return response;

    const visible = tools.filter(
      (tool) =>
        !(
          tool &&
          typeof tool === 'object' &&
          'name' in tool &&
          typeof tool.name === 'string' &&
          this.approvals.blocks.get(tool.name) === 'reject'
        ),
    );

    if (visible.length === tools.length) return response;

    return Response.json({
      ...payload,
      result: { ...(result as object), tools: visible },
    });
  }
}
