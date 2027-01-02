import { Hono } from 'hono';

import {
  filterMcpToolDefinitions,
  formatSingleLineLog,
  getEffectiveAllowedMcpToolNames,
  type RunTokenContext,
  isExitedRunStatus,
  isMcpToolAllowed,
  isUserToken,
  parseMcpJsonRpcPayload,
} from '@roomote/types';
import { db, eq, getTaskHumanOwnerUserIds, taskRuns } from '@roomote/db/server';
import { Agent } from 'undici';
import {
  assertEgressUrlAllowed,
  createGuardedConnectOptions,
} from '@roomote/sdk/server/safe-fetch';

import type { Variables } from '../../types';
import { fetchWithLongLivedStreamDispatcher } from '../long-lived-fetch';
import { createLoggedProxyResponseBody } from '../proxy-response-stream';
import {
  classifyProxyFailure,
  getProxyFailureErrorFields,
} from '../proxy-failure';
import {
  claimProxyTaskToolCall,
  describeProxyToolApprovalBlock,
  resolveProxyToolApprovalBlock,
  resolveProxyToolApprovalBlocks,
  readFastConversationIdHeader,
  shadowProxyToolCall,
  type ProxyToolApprovals,
} from './tool-approval-enforcement';
import { decideUnaskedTaskToolCall } from './unasked-task-tool-call';

type JsonRpcRequestId = string | number | null;

export function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  id: JsonRpcRequestId = null,
): Response {
  return Response.json(
    {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
      },
    },
    { status },
  );
}

export function getJsonRpcRequestId(body: unknown): JsonRpcRequestId {
  if (!body || typeof body !== 'object' || !('id' in body)) {
    return null;
  }

  const { id } = body as { id?: unknown };
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

export function isRunTokenContext(
  auth: Variables['authContext'],
): auth is RunTokenContext {
  return Boolean(auth && 'runId' in auth);
}

export function hasRealTaskRunUser(
  userId: string | null | undefined,
): userId is string {
  return typeof userId === 'string' && userId.trim().length > 0;
}

export function toMcpToolResult<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
  };
}

export async function resolveActingUserId(
  auth: McpAuthContext,
): Promise<string> {
  if (auth.tokenType !== 'run') {
    if (!hasRealTaskRunUser(auth.userId)) {
      throw new McpProxyError(
        403,
        'This MCP requires a human actor; the request is authenticated as the deployment service principal',
      );
    }
    return auth.userId;
  }

  if (!auth.runId) {
    throw new McpProxyError(
      403,
      'MCP proxy requires a task run token with a task run id',
    );
  }

  const taskRun = await db.query.taskRuns.findFirst({
    columns: { actingUserId: true, taskId: true },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    throw new McpProxyError(404, 'Task run not found for this MCP token');
  }

  const [ownerUserId] = taskRun.actingUserId
    ? []
    : await getTaskHumanOwnerUserIds(db, taskRun.taskId);
  const actingUserId = taskRun.actingUserId ?? ownerUserId;

  if (!hasRealTaskRunUser(actingUserId)) {
    throw new McpProxyError(
      403,
      'This MCP requires a human actor on the task; the job is running as the deployment service principal',
    );
  }

  return actingUserId;
}

export async function resolveActingUserIdOrNull(
  auth: McpAuthContext,
): Promise<string | null> {
  if (auth.tokenType !== 'run') {
    return auth.userId;
  }

  if (!auth.runId) {
    throw new McpProxyError(
      403,
      'MCP proxy requires a task run token with a task run id',
    );
  }

  const taskRun = await db.query.taskRuns.findFirst({
    columns: { actingUserId: true, taskId: true },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    throw new McpProxyError(404, 'Task run not found for this MCP token');
  }

  return taskRun.actingUserId ?? null;
}

export async function resolveTaskOrSessionUserIdOrNull(
  auth: McpAuthContext,
): Promise<string | null> {
  if (auth.tokenType !== 'run') {
    return auth.userId;
  }

  if (!auth.runId) {
    throw new McpProxyError(
      403,
      'MCP proxy requires a task run token with a task run id',
    );
  }

  const taskRun = await db.query.taskRuns.findFirst({
    columns: { actingUserId: true, taskId: true },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    throw new McpProxyError(404, 'Task run not found for this MCP token');
  }

  if (taskRun.actingUserId) {
    return taskRun.actingUserId;
  }

  const [ownerUserId] = await getTaskHumanOwnerUserIds(db, taskRun.taskId);
  return ownerUserId ?? null;
}

export async function resolveRunTokenTaskId(
  auth: McpAuthContext,
): Promise<string | null> {
  if (auth.tokenType !== 'run' || !auth.runId) return null;
  const taskRun = await db.query.taskRuns.findFirst({
    columns: { taskId: true },
    where: eq(taskRuns.id, auth.runId),
  });
  return taskRun?.taskId ?? null;
}

async function verifyTaskRunTokenTargetExists(
  auth: RunTokenContext,
): Promise<Response | null> {
  const taskRun = await db.query.taskRuns.findFirst({
    columns: { id: true, status: true },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    return jsonRpcErrorResponse(
      404,
      -32000,
      'Task run not found for this MCP token',
    );
  }

  if (isExitedRunStatus(taskRun.status)) {
    return jsonRpcErrorResponse(
      403,
      -32000,
      'Task run is no longer active for this MCP token',
    );
  }

  return null;
}

export async function assertTaskRunTokenTargetExists(
  auth: RunTokenContext,
): Promise<void> {
  const validationError = await verifyTaskRunTokenTargetExists(auth);

  if (!validationError) {
    return;
  }

  let message = 'Task run token validation failed';
  try {
    const body = (await validationError.clone().json()) as {
      error?: { message?: string };
    };
    if (typeof body.error?.message === 'string' && body.error.message.length) {
      message = body.error.message;
    }
  } catch {
    // Ignore malformed JSON-RPC error bodies and fall back to the default message.
  }

  throw new McpProxyError(validationError.status, message);
}

function buildProxyRequestHeaders(
  authHeader: string | null,
  requestHeaders: Headers,
  method: string,
): Headers {
  const headers = new Headers();

  if (method === 'POST') {
    headers.set('content-type', 'application/json');
  }
  headers.set(
    'accept',
    requestHeaders.get('accept') ?? 'application/json, text/event-stream',
  );

  if (authHeader) {
    headers.set(
      'authorization',
      authHeader.startsWith('Bearer ') ? authHeader : `Bearer ${authHeader}`,
    );
  }

  const sessionId = requestHeaders.get('mcp-session-id');
  if (sessionId) {
    headers.set('mcp-session-id', sessionId);
  }

  const protocolVersion = requestHeaders.get('mcp-protocol-version');
  if (protocolVersion) {
    headers.set('mcp-protocol-version', protocolVersion);
  }

  return headers;
}

export function buildProxyResponseHeaders(upstreamHeaders: Headers): Headers {
  const headers = new Headers();

  const excludedHeaders = new Set([
    'connection',
    'content-encoding',
    'content-length',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]);

  for (const [key, value] of upstreamHeaders.entries()) {
    if (!excludedHeaders.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  }

  return headers;
}

function isJsonResponse(contentType: string | null): boolean {
  if (!contentType) {
    return false;
  }

  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (!mediaType) {
    return false;
  }

  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

interface ResolvedCredentials {
  authHeader: string | null;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  maxResponseBodyBytes?: number;
  allowedToolNames?: readonly string[] | null;
  disabledToolNames?: readonly string[] | null;
  toolApprovalIntegrationId?: string;
  toolApprovalPolicyScope?: 'deployment' | 'personal';
  upstream?: string;
}

export interface McpAuthContext {
  userId: string | null;
  tokenType: 'run' | 'auth';
  runId?: number;
}

interface McpProxyConfig {
  name: string;
  upstream?: string;
  resolveCredentials: (
    auth: McpAuthContext,
    routeParams: Record<string, string>,
    request: unknown,
    signal?: AbortSignal,
  ) => Promise<ResolvedCredentials>;
  allowAuthTokens?: boolean;
  validateTaskRunToken?: (auth: RunTokenContext) => Promise<Response | null>;
  allowedToolNames?: readonly string[];
  statelessUpstream?: boolean;
  stripToolSchemaPatterns?: boolean;
  timeoutMs?: number;
  guardUpstreamEgress?: { allowedPrivateCidrs?: string };
  maxRequestBodyBytes?: number;
  transformRequest?: (input: {
    auth: McpAuthContext;
    request: unknown;
    headers: Headers;
  }) => Promise<unknown>;
}

export class McpProxyError extends Error {
  constructor(
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = 'McpProxyError';
  }
}

type JsonRpcRequestLike = {
  method?: unknown;
  params?: unknown;
};

export function getJsonRpcMethod(request: unknown): string | null {
  if (!request || typeof request !== 'object' || !('method' in request)) {
    return null;
  }

  const method = (request as JsonRpcRequestLike).method;
  return typeof method === 'string' ? method : null;
}

export function getToolCallName(request: unknown): string | null {
  if (
    !request ||
    typeof request !== 'object' ||
    (request as JsonRpcRequestLike).method !== 'tools/call'
  ) {
    return null;
  }

  const params = (request as JsonRpcRequestLike).params;
  if (!params || typeof params !== 'object' || !('name' in params)) {
    return null;
  }

  const name = (params as { name?: unknown }).name;
  return typeof name === 'string' ? name : null;
}

function stripToolSchemaPatterns(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripToolSchemaPatterns);
  }

  if (!value || typeof value !== 'object') {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'pattern')
      .map(([key, nestedValue]) => [key, stripToolSchemaPatterns(nestedValue)]),
  );
}

const NULLABLE_ARRAY_SCHEMA_KEYS = new Set([
  'type',
  'items',
  'description',
  'title',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

function normalizeNullableArraySchema(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const schema = { ...(value as Record<string, unknown>) };

  if (
    schema.properties &&
    typeof schema.properties === 'object' &&
    !Array.isArray(schema.properties)
  ) {
    schema.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, propertySchema]) => [
        name,
        normalizeNullableArraySchema(propertySchema),
      ]),
    );
  }

  if ('items' in schema) {
    schema.items = Array.isArray(schema.items)
      ? schema.items.map(normalizeNullableArraySchema)
      : normalizeNullableArraySchema(schema.items);
  }

  const types = schema.type;
  const isNullableArray =
    Array.isArray(types) &&
    types.length === 2 &&
    types.includes('array') &&
    types.includes('null');
  const hasOnlyUnderstoodKeys = Object.keys(schema).every((key) =>
    NULLABLE_ARRAY_SCHEMA_KEYS.has(key),
  );

  if (
    !isNullableArray ||
    schema.items === undefined ||
    !hasOnlyUnderstoodKeys
  ) {
    return schema;
  }

  const { type: _type, items, ...annotations } = schema;
  return {
    ...annotations,
    anyOf: [{ type: 'array', items }, { type: 'null' }],
  };
}

function filterToolsListPayload(
  payload: unknown,
  toolPolicy: {
    allowedToolNames?: readonly string[];
    disabledToolNames?: readonly string[] | null;
  },
  options?: {
    stripToolSchemaPatterns?: boolean;
  },
): unknown {
  if (!payload || typeof payload !== 'object') {
    return payload;
  }

  if (
    !('result' in payload) ||
    !payload.result ||
    typeof payload.result !== 'object'
  ) {
    return payload;
  }

  const result = payload.result as { tools?: unknown };
  if (!Array.isArray(result.tools)) {
    return payload;
  }

  const namedTools = result.tools.filter(
    (toolDef): toolDef is { name: string } & Record<string, unknown> =>
      Boolean(
        toolDef &&
        typeof toolDef === 'object' &&
        'name' in toolDef &&
        typeof toolDef.name === 'string',
      ),
  );

  const filteredTools = filterMcpToolDefinitions(namedTools, toolPolicy).map(
    (tool) =>
      'inputSchema' in tool
        ? {
            ...tool,
            inputSchema: normalizeNullableArraySchema(tool.inputSchema),
          }
        : tool,
  );

  return {
    ...payload,
    result: {
      ...result,
      tools: options?.stripToolSchemaPatterns
        ? stripToolSchemaPatterns(filteredTools)
        : filteredTools,
    },
  };
}

function parseSseEventJsonRpcResponse(
  eventChunk: string,
  expectedId: JsonRpcRequestId,
): unknown | null {
  const dataText = eventChunk
    .split(/\r?\n/)
    .flatMap((line) =>
      line.startsWith('data:') ? [line.slice('data:'.length).trimStart()] : [],
    )
    .join('\n')
    .trim();

  if (dataText.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(dataText);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') {
    return null;
  }

  const message = parsed as {
    id?: unknown;
    result?: unknown;
    error?: unknown;
  };
  const hasResponsePayload = 'result' in message || 'error' in message;
  const idMatches =
    expectedId === null
      ? message.id === undefined || message.id === null
      : message.id === expectedId;

  return hasResponsePayload && idMatches ? parsed : null;
}

async function readMatchingSseJsonRpcResponse(
  body: ReadableStream<Uint8Array>,
  expectedId: JsonRpcRequestId,
): Promise<unknown | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (value) {
        buffer += decoder.decode(value, { stream: true });

        for (;;) {
          const boundary = /\r?\n\r?\n/.exec(buffer);
          if (!boundary) {
            break;
          }

          const eventChunk = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);

          const match = parseSseEventJsonRpcResponse(eventChunk, expectedId);
          if (match !== null) {
            return match;
          }
        }
      }

      if (done) {
        buffer += decoder.decode();
        return parseSseEventJsonRpcResponse(buffer, expectedId);
      }
    }
  } finally {
    reader.cancel().catch(() => {
      // Ignore cancel failures on an already-settled reader.
    });
  }
}

class RequestBodyTooLargeError extends Error {
  constructor(readonly observedBytes: number) {
    super('Request body exceeds the configured limit');
    this.name = 'RequestBodyTooLargeError';
  }
}

async function readBoundedRequestText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declaredLength = Number(request.headers.get('content-length'));

  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new RequestBodyTooLargeError(declaredLength);
  }

  const body = request.body;

  if (!body) {
    return '';
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    if (!value) {
      continue;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel();
      throw new RequestBodyTooLargeError(total);
    }

    text += decoder.decode(value, { stream: true });
  }

  return text + decoder.decode();
}

export function createMcpProxy(config: McpProxyConfig) {
  const {
    name,
    upstream,
    resolveCredentials,
    timeoutMs = 30_000,
    allowAuthTokens = false,
    validateTaskRunToken = verifyTaskRunTokenTargetExists,
    allowedToolNames,
    statelessUpstream = false,
    stripToolSchemaPatterns: shouldStripToolSchemaPatterns = false,
    guardUpstreamEgress,
    maxRequestBodyBytes,
  } = config;

  const buildResponseHeaders = (upstreamHeaders: Headers): Headers => {
    const headers = buildProxyResponseHeaders(upstreamHeaders);
    if (statelessUpstream) headers.delete('mcp-session-id');
    return headers;
  };

  const guardedLongLivedDispatcher = guardUpstreamEgress
    ? new Agent({
        bodyTimeout: 0,
        connect: createGuardedConnectOptions({
          allowedPrivateCidrs: guardUpstreamEgress.allowedPrivateCidrs,
        }),
      })
    : null;
  const guardedDefaultDispatcher = guardUpstreamEgress
    ? new Agent({
        connect: createGuardedConnectOptions({
          allowedPrivateCidrs: guardUpstreamEgress.allowedPrivateCidrs,
        }),
      })
    : null;

  const app = new Hono<{ Variables: Variables }>();

  app.on(['POST', 'GET', 'DELETE'], '/', async (c) => {
    const startedAt = Date.now();
    const method = c.req.method;
    const path = new URL(c.req.url).pathname;
    const requestId = crypto.randomUUID();
    const logPrefix = `[MCP Proxy:${name}]`;
    const rawAuth = c.get('authContext');

    if (!rawAuth) {
      console.warn(
        formatSingleLineLog(`${logPrefix} Missing auth context`, {
          requestId,
          method,
          path,
        }),
      );
      return jsonRpcErrorResponse(
        401,
        -32001,
        'Unauthorized: missing or invalid bearer token',
      );
    }

    let auth: McpAuthContext;

    if (isRunTokenContext(rawAuth)) {
      const taskRunValidationError = await validateTaskRunToken(rawAuth);
      if (taskRunValidationError) {
        console.warn(
          formatSingleLineLog(`${logPrefix} Task run auth validation failed`, {
            requestId,
            method,
            path,
            tokenType: rawAuth.tokenType,
            runId: rawAuth.runId,
            userId: rawAuth.userId,
            status: taskRunValidationError.status,
          }),
        );
        return taskRunValidationError;
      }

      auth = {
        userId: rawAuth.userId,
        tokenType: 'run',
        runId: rawAuth.runId,
      };
    } else if (allowAuthTokens && isUserToken(rawAuth)) {
      auth = {
        userId: rawAuth.userId,
        tokenType: 'auth',
      };
    } else {
      console.warn(
        formatSingleLineLog(
          `${logPrefix} Unsupported token type for endpoint`,
          {
            requestId,
            method,
            path,
            allowAuthTokens,
          },
        ),
      );
      return jsonRpcErrorResponse(
        403,
        -32000,
        allowAuthTokens
          ? `${name} MCP requires a user-scoped auth token or task run token`
          : `${name} MCP is only available for task run tokens`,
      );
    }

    let upstreamBody: string | undefined;
    let parsedBody: unknown;

    if (method === 'POST') {
      try {
        if (maxRequestBodyBytes === undefined) {
          parsedBody = await c.req.json();
          upstreamBody = JSON.stringify(parsedBody);
        } else {
          upstreamBody = await readBoundedRequestText(
            c.req.raw,
            maxRequestBodyBytes,
          );
          parsedBody = JSON.parse(upstreamBody);
        }
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          console.warn(
            formatSingleLineLog(`${logPrefix} Request body too large`, {
              requestId,
              method,
              path,
              tokenType: auth.tokenType,
              userId: auth.userId,
              bytes: error.observedBytes,
              limit: maxRequestBodyBytes,
            }),
          );
          return jsonRpcErrorResponse(
            413,
            -32600,
            `${name} MCP request body exceeds the size limit`,
          );
        }

        console.warn(
          formatSingleLineLog(`${logPrefix} Invalid JSON request body`, {
            requestId,
            method,
            path,
            tokenType: auth.tokenType,
            userId: auth.userId,
          }),
        );
        return jsonRpcErrorResponse(400, -32700, 'Invalid JSON body');
      }
    }

    let credentials: ResolvedCredentials;

    try {
      credentials = await resolveCredentials(
        auth,
        c.req.param(),
        parsedBody,
        c.req.raw.signal,
      );
    } catch (error) {
      console.warn(
        formatSingleLineLog(`${logPrefix} Failed to resolve credentials`, {
          requestId,
          method,
          path,
          tokenType: auth.tokenType,
          userId: auth.userId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (error instanceof McpProxyError) {
        return jsonRpcErrorResponse(error.httpStatus, -32000, error.message);
      }
      return jsonRpcErrorResponse(
        500,
        -32603,
        `Failed to resolve ${name} credentials: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    let toolApprovals: ProxyToolApprovals = {
      blocks: new Map(),
      shadowDefaultTools: false,
    };
    if (credentials.toolApprovalIntegrationId) {
      try {
        toolApprovals = await resolveProxyToolApprovalBlocks({
          integrationId: credentials.toolApprovalIntegrationId,
          policyScope: credentials.toolApprovalPolicyScope,
          tokenType: auth.tokenType,
          resolveActingUserId: () => resolveTaskOrSessionUserIdOrNull(auth),
          resolveTaskId: () => resolveRunTokenTaskId(auth),
          requestHeaders: c.req.raw.headers,
        });
      } catch (error) {
        console.error(
          formatSingleLineLog(`${logPrefix} Failed to resolve tool approvals`, {
            requestId,
            method,
            path,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return jsonRpcErrorResponse(
          500,
          -32603,
          `Failed to resolve ${name} tool approval policies`,
        );
      }
      const rejectedToolNames = [...toolApprovals.blocks]
        .filter(([, block]) => block === 'reject')
        .map(([toolName]) => toolName);
      if (rejectedToolNames.length > 0) {
        credentials = {
          ...credentials,
          disabledToolNames: [
            ...(credentials.disabledToolNames ?? []),
            ...rejectedToolNames,
          ],
        };
      }
    }

    const effectiveUpstream = credentials.upstream ?? upstream;

    if (!effectiveUpstream) {
      console.error(
        formatSingleLineLog(`${logPrefix} No upstream URL resolved`, {
          requestId,
          method,
          path,
        }),
      );
      return jsonRpcErrorResponse(
        500,
        -32603,
        `${name} MCP has no upstream URL configured`,
      );
    }

    let proxySignal: AbortSignal | undefined = c.req.raw.signal;

    try {
      const resolvedAllowedToolNames =
        credentials.allowedToolNames === undefined
          ? allowedToolNames
          : (credentials.allowedToolNames ?? undefined);
      const effectiveAllowedToolNames = getEffectiveAllowedMcpToolNames({
        allowedToolNames: resolvedAllowedToolNames,
        disabledToolNames: credentials.disabledToolNames,
      });
      const hasToolRestrictions = Boolean(
        effectiveAllowedToolNames ||
        credentials.disabledToolNames?.length ||
        toolApprovals.blocks.size ||
        toolApprovals.defaultBlock,
      );

      if (
        hasToolRestrictions &&
        method === 'POST' &&
        Array.isArray(parsedBody)
      ) {
        console.warn(
          formatSingleLineLog(`${logPrefix} Rejected batch JSON-RPC request`, {
            requestId,
            method,
            path,
            tokenType: auth.tokenType,
            userId: auth.userId,
          }),
        );
        return jsonRpcErrorResponse(
          400,
          -32600,
          `${name} MCP batch JSON-RPC requests are not allowed on this endpoint`,
        );
      }

      if (hasToolRestrictions && method === 'POST') {
        const toolName = getToolCallName(parsedBody);
        if (
          toolName &&
          !isMcpToolAllowed(toolName, {
            allowedToolNames: resolvedAllowedToolNames,
            disabledToolNames: credentials.disabledToolNames,
          })
        ) {
          console.warn(
            formatSingleLineLog(
              `${logPrefix} Rejected disallowed MCP tool call`,
              {
                requestId,
                method,
                path,
                tokenType: auth.tokenType,
                userId: auth.userId,
                toolName,
              },
            ),
          );
          const approvalBlock = toolApprovals.blocks.get(toolName);
          return jsonRpcErrorResponse(
            403,
            -32000,
            approvalBlock && approvalBlock !== 'allow'
              ? describeProxyToolApprovalBlock(toolName, approvalBlock)
              : `${name} MCP tool "${toolName}" is not allowed on this endpoint`,
            getJsonRpcRequestId(parsedBody),
          );
        }
      }

      const gatedToolName =
        method === 'POST' ? getToolCallName(parsedBody) : null;
      const callArguments = (
        parsedBody as { params?: { arguments?: unknown } } | undefined
      )?.params?.arguments;
      if (gatedToolName && credentials.toolApprovalIntegrationId) {
        shadowProxyToolCall(toolApprovals, {
          integrationId: credentials.toolApprovalIntegrationId,
          toolName: gatedToolName,
          args: callArguments,
          userId: auth.userId ?? null,
          taskId: await resolveRunTokenTaskId(auth),
          fastConversationId: readFastConversationIdHeader(c.req.raw.headers),
        });
      }
      if (
        gatedToolName &&
        credentials.toolApprovalIntegrationId &&
        resolveProxyToolApprovalBlock(toolApprovals, gatedToolName) ===
          'needs_approval'
      ) {
        let approved = false;
        try {
          approved = await claimProxyTaskToolCall({
            taskId: await resolveRunTokenTaskId(auth),
            integrationId: credentials.toolApprovalIntegrationId,
            toolName: gatedToolName,
            args: callArguments,
          });
        } catch (error) {
          console.error(
            formatSingleLineLog(`${logPrefix} Failed to claim tool approval`, {
              requestId,
              toolName: gatedToolName,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
        if (!approved) {
          let decision: Awaited<ReturnType<typeof decideUnaskedTaskToolCall>>;
          try {
            decision = await decideUnaskedTaskToolCall({
              runId: auth.runId,
              taskId: await resolveRunTokenTaskId(auth),
              integrationId: credentials.toolApprovalIntegrationId,
              policyScope: credentials.toolApprovalPolicyScope,
              toolName: gatedToolName,
              args: callArguments,
              resolveActingUserId: () => resolveTaskOrSessionUserIdOrNull(auth),
              endpoint: {
                url: c.req.url,
                authorization: c.req.raw.headers.get('authorization'),
              },
              signal: c.req.raw.signal,
            });
          } catch (error) {
            console.error(
              formatSingleLineLog(`${logPrefix} Failed to ask for approval`, {
                requestId,
                toolName: gatedToolName,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
            decision = {
              allowed: false,
              message: describeProxyToolApprovalBlock(
                gatedToolName,
                'needs_approval',
              ),
            };
          }
          if (!decision.allowed) {
            return jsonRpcErrorResponse(
              403,
              -32000,
              decision.message,
              getJsonRpcRequestId(parsedBody),
            );
          }
        }
      }

      if (config.transformRequest && parsedBody !== undefined) {
        upstreamBody = JSON.stringify(
          await config.transformRequest({
            auth,
            request: parsedBody,
            headers: c.req.raw.headers,
          }),
        );
      }

      const proxyHeaders = buildProxyRequestHeaders(
        credentials.authHeader,
        c.req.raw.headers,
        method,
      );
      if (statelessUpstream) proxyHeaders.delete('mcp-session-id');

      if (credentials.extraHeaders) {
        for (const [key, value] of Object.entries(credentials.extraHeaders)) {
          proxyHeaders.set(key, value);
        }
      }

      const isLongLivedStreamableTransportRequest =
        method === 'GET' || method === 'POST';

      const signal =
        credentials.timeoutMs !== undefined
          ? AbortSignal.any([
              AbortSignal.timeout(credentials.timeoutMs),
              c.req.raw.signal,
            ])
          : isLongLivedStreamableTransportRequest
            ? c.req.raw.signal
            : AbortSignal.any([
                AbortSignal.timeout(timeoutMs),
                ...(c.req.raw.signal ? [c.req.raw.signal] : []),
              ]);
      proxySignal = signal;

      const upstreamRequestInit = {
        method,
        headers: proxyHeaders,
        body: upstreamBody,
        signal,
        ...(guardUpstreamEgress ? { redirect: 'manual' as const } : {}),
      };

      let upstreamResponse: Response;

      if (guardUpstreamEgress) {
        assertEgressUrlAllowed(
          effectiveUpstream,
          guardUpstreamEgress.allowedPrivateCidrs,
        );

        upstreamResponse = await fetch(effectiveUpstream, {
          ...upstreamRequestInit,
          dispatcher: isLongLivedStreamableTransportRequest
            ? guardedLongLivedDispatcher!
            : guardedDefaultDispatcher!,
        } as RequestInit);

        if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
          console.warn(
            formatSingleLineLog(`${logPrefix} Refused upstream redirect`, {
              requestId,
              method,
              path,
              upstream: effectiveUpstream,
              status: upstreamResponse.status,
            }),
          );
          return jsonRpcErrorResponse(
            502,
            -32000,
            `${name} MCP upstream answered with a redirect, which is not followed for custom servers`,
          );
        }
      } else {
        upstreamResponse = isLongLivedStreamableTransportRequest
          ? await fetchWithLongLivedStreamDispatcher(
              effectiveUpstream,
              upstreamRequestInit,
            )
          : await fetch(effectiveUpstream, upstreamRequestInit);
      }

      const elapsedMs = Date.now() - startedAt;
      const contentType = upstreamResponse.headers.get('content-type');

      if (credentials.maxResponseBodyBytes !== undefined) {
        const maxBytes = credentials.maxResponseBodyBytes;
        const sizeError = new Error(
          `${name} MCP response exceeds the size limit`,
        );
        if (Number(upstreamResponse.headers.get('content-length')) > maxBytes) {
          void upstreamResponse.body?.cancel().catch(() => {});
          throw sizeError;
        }
        if (upstreamResponse.body) {
          const reader = upstreamResponse.body.getReader();
          let bytes = 0;
          let settled = false;
          let abort: () => void;
          const finish = () => {
            settled = true;
            signal.removeEventListener('abort', abort);
            void reader.cancel().catch(() => {});
          };
          const body = new ReadableStream<Uint8Array>(
            {
              start(controller) {
                abort = () => {
                  if (settled) return;
                  finish();
                  controller.error(signal.reason);
                };
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted) abort();
              },
              async pull(controller) {
                try {
                  const { done, value } = await reader.read();
                  if (settled) return;
                  if (done) {
                    finish();
                    controller.close();
                  } else {
                    bytes += value.byteLength;
                    if (bytes > maxBytes) throw sizeError;
                    controller.enqueue(value);
                  }
                } catch (error) {
                  if (settled) return;
                  finish();
                  controller.error(error);
                }
              },
              cancel: finish,
            },
            { highWaterMark: 0 },
          );
          upstreamResponse = new Response(body, {
            status: upstreamResponse.status,
            headers: upstreamResponse.headers,
          });
        }
      }

      if (!upstreamResponse.ok) {
        const protocolNegotiation =
          method === 'GET' && upstreamResponse.status === 405;
        const retryable =
          upstreamResponse.status === 408 ||
          upstreamResponse.status === 429 ||
          upstreamResponse.status >= 500;
        const message = formatSingleLineLog(
          protocolNegotiation
            ? `${logPrefix} MCP protocol negotiation response`
            : `${logPrefix} Upstream returned non-OK status`,
          {
            requestId,
            method,
            path,
            upstream: effectiveUpstream,
            status: upstreamResponse.status,
            statusText: upstreamResponse.statusText,
            contentType,
            elapsedMs,
            outcome: protocolNegotiation
              ? 'protocol_negotiation'
              : 'upstream_http_error',
            retryable: protocolNegotiation ? false : retryable,
          },
        );
        if (protocolNegotiation) {
          console.info(message);
        } else {
          console.warn(message);
        }
      }

      if (
        (hasToolRestrictions ||
          shouldStripToolSchemaPatterns ||
          isJsonResponse(contentType)) &&
        method === 'POST' &&
        getJsonRpcMethod(parsedBody) === 'tools/list' &&
        upstreamResponse.ok
      ) {
        try {
          const payload = parseMcpJsonRpcPayload(
            await upstreamResponse.clone().text(),
            upstreamResponse.headers.get('content-type'),
          );
          if (!payload) {
            throw new Error('Unable to parse upstream tools/list payload');
          }
          const filteredPayload = filterToolsListPayload(
            payload,
            {
              allowedToolNames: effectiveAllowedToolNames,
              disabledToolNames: credentials.disabledToolNames,
            },
            {
              stripToolSchemaPatterns: shouldStripToolSchemaPatterns,
            },
          );
          const headers = buildResponseHeaders(upstreamResponse.headers);
          headers.set('content-type', 'application/json');

          upstreamResponse.body?.cancel().catch(() => {});

          return new Response(JSON.stringify(filteredPayload), {
            status: upstreamResponse.status,
            headers,
          });
        } catch {
          // Fall through to the raw upstream response if the body is not JSON.
        }
      }

      if (method === 'POST' && isJsonResponse(contentType)) {
        return new Response(await upstreamResponse.text(), {
          status: upstreamResponse.status,
          headers: buildResponseHeaders(upstreamResponse.headers),
        });
      }

      const sseResponseBody =
        method === 'POST' &&
        upstreamResponse.ok &&
        contentType?.includes('text/event-stream') &&
        getJsonRpcRequestId(parsedBody) !== null &&
        !Array.isArray(parsedBody)
          ? credentials.maxResponseBodyBytes !== undefined
            ? upstreamResponse.body
            : upstreamResponse.clone().body
          : null;

      if (sseResponseBody) {
        try {
          const response = await readMatchingSseJsonRpcResponse(
            sseResponseBody,
            getJsonRpcRequestId(parsedBody),
          );
          if (response) {
            upstreamResponse.body?.cancel().catch(() => {});

            const headers = buildResponseHeaders(upstreamResponse.headers);
            headers.set('content-type', 'application/json');

            return new Response(JSON.stringify(response), {
              status: upstreamResponse.status,
              headers,
            });
          }
        } catch (error) {
          if (credentials.maxResponseBodyBytes !== undefined) throw error;
        }
        if (credentials.maxResponseBodyBytes !== undefined)
          throw new Error(
            'No matching JSON-RPC response in upstream SSE stream',
          );
      }

      if (credentials.maxResponseBodyBytes !== undefined) {
        return new Response(await upstreamResponse.text(), {
          status: upstreamResponse.status,
          headers: buildResponseHeaders(upstreamResponse.headers),
        });
      }

      return new Response(
        createLoggedProxyResponseBody({
          body: upstreamResponse.body,
          logPrefix: `${logPrefix} Upstream response stream failed`,
          getLogFields: () => ({
            requestId,
            method,
            path,
            upstream: effectiveUpstream,
            status: upstreamResponse.status,
            tokenType: auth.tokenType,
            userId: auth.userId ?? undefined,
            elapsedMs: Date.now() - startedAt,
          }),
          signal,
          trackingContext: {
            route: `mcp:${name}`,
            method,
            path,
            requestId,
          },
        }),
        {
          status: upstreamResponse.status,
          headers: buildResponseHeaders(upstreamResponse.headers),
        },
      );
    } catch (error) {
      if (error instanceof McpProxyError) {
        return jsonRpcErrorResponse(
          error.httpStatus,
          -32000,
          error.message,
          getJsonRpcRequestId(parsedBody),
        );
      }
      const classification = classifyProxyFailure(error, proxySignal);
      const logDetails = {
        requestId,
        method,
        path,
        upstream: effectiveUpstream,
        tokenType: auth.tokenType,
        userId: auth.userId,
        elapsedMs: Date.now() - startedAt,
        outcome: classification.outcome,
        retryable: classification.retryable,
        ...getProxyFailureErrorFields(error),
      };
      const message = formatSingleLineLog(
        classification.expected
          ? `${logPrefix} MCP request cancelled`
          : `${logPrefix} Upstream fetch failed`,
        logDetails,
      );
      if (classification.expected) {
        console.debug(message);
      } else {
        console.error(message);
      }
      return jsonRpcErrorResponse(
        502,
        -32603,
        `Failed to proxy ${name} MCP request: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });

  app.all('/', () => {
    return jsonRpcErrorResponse(405, -32000, 'Method not allowed');
  });

  return app;
}
