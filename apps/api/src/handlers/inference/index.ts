import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { evaluateJevgrepRequest } from './jevgrep';

import {
  formatSingleLineLog,
  rebaseRoomoteModelIdToUpstream,
  ROOMOTE_INFERENCE_PROVIDER_ID,
  AGENT_SAFETY_STOP_CODE,
  AGENT_SAFETY_STOP_TEXT,
} from '@roomote/types';
import {
  db,
  DevLoginInferencePlaceholderError,
  eq,
  taskRuns,
  admitTaskInferenceRequest,
} from '@roomote/db/server';
import { recordLlmUsage } from '@roomote/sdk/server';

import type { Variables } from '../../types';
import { fetchWithLongLivedStreamDispatcher } from '../long-lived-fetch';
import {
  createLoggedProxyResponseBody,
  createSseKeepaliveProxyBody,
} from '../proxy-response-stream';
import {
  buildProxyResponseHeaders,
  isRunTokenContext,
} from '../mcp/proxy-utils';
import {
  getInferenceProvider,
  isInferencePathAllowed,
  resolveGatewayUpstream,
  type GatewayUpstreamResolution,
} from './registry';

const REQUEST_HEADER_DENYLIST = new Set([
  'authorization',
  'api-key',
  'x-api-key',
  'x-goog-api-key',
  'chatgpt-account-id',
  'openai-intent',
  'x-initiator',
  'copilot-vision-request',
  'cookie',
  'host',
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'expect',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
]);

const ROOMOTE_USER_AGENT_PRODUCT = 'roomote';

function recordLiteLlmResponseCost(options: {
  requestId: string;
  runId: number;
  headers: Headers;
}): void {
  const cost = Number(options.headers.get('x-litellm-response-cost'));

  if (!Number.isFinite(cost) || cost <= 0) {
    return;
  }

  const modelGroup = options.headers.get('x-litellm-model-group')?.trim();

  void db.query.taskRuns
    .findFirst({
      where: eq(taskRuns.id, options.runId),
      columns: { taskId: true },
    })
    .then((run) => {
      if (!run?.taskId) {
        return undefined;
      }

      return recordLlmUsage({
        eventKey: `inference-gateway:${options.requestId}`,
        source: 'inference-gateway',
        usageType: 'inference',
        taskId: run.taskId,
        runId: options.runId,
        providerId: 'litellm',
        modelId: modelGroup ? `litellm/${modelGroup}` : null,
        inputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        totalTokens: null,
        contextTokens: null,
        costMicroUsd: Math.round(cost * 1_000_000),
        costSource: 'litellm_gateway',
      });
    })
    .catch((error) => {
      console.warn(
        formatSingleLineLog('Failed to record LiteLLM response cost', {
          requestId: options.requestId,
          runId: options.runId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    });
}

function buildUpstreamRequestHeaders(
  requestHeaders: Headers,
  injectedHeaders: Record<string, string>,
): Headers {
  const headers = new Headers();

  for (const [key, value] of requestHeaders.entries()) {
    if (!REQUEST_HEADER_DENYLIST.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  }

  for (const [key, value] of Object.entries(injectedHeaders)) {
    headers.set(key, value);
  }

  return headers;
}

export const INFERENCE_SSE_KEEPALIVE_INTERVAL_MS = 15_000;

function isEventStreamResponse(headers: Headers): boolean {
  return (
    headers.get('content-type')?.toLowerCase().includes('text/event-stream') ??
    false
  );
}

function buildInferenceResponseHeaders(upstreamHeaders: Headers): Headers {
  const headers = buildProxyResponseHeaders(upstreamHeaders);

  if (!isEventStreamResponse(headers)) {
    return headers;
  }

  const cacheControl = headers.get('cache-control');
  const directives =
    cacheControl?.split(',').map((directive) => directive.trim()) ?? [];

  if (
    !directives.some((directive) => directive.toLowerCase() === 'no-transform')
  ) {
    headers.set(
      'cache-control',
      [...directives, 'no-transform'].filter(Boolean).join(', '),
    );
  }

  return headers;
}

function rewriteRoomoteRequestModel(bodyText: string): string {
  if (!bodyText.includes(`"${ROOMOTE_INFERENCE_PROVIDER_ID}/`)) {
    return bodyText;
  }

  try {
    const body: unknown = JSON.parse(bodyText);

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return bodyText;
    }

    const request = body as Record<string, unknown>;
    const model = request.model;
    const upstreamModel =
      typeof model === 'string' ? rebaseRoomoteModelIdToUpstream(model) : null;
    if (upstreamModel === null) {
      return bodyText;
    }

    return JSON.stringify({
      ...request,
      model: upstreamModel,
    });
  } catch {
    return bodyText;
  }
}

function extractUpstreamPath(pathname: string, providerId: string): string {
  const marker = `/${providerId}/`;
  const markerIndex = pathname.indexOf(marker);

  return markerIndex === -1
    ? ''
    : pathname.slice(markerIndex + marker.length - 1);
}

function copilotRequestBodyHasVisionContent(bodyText: string): boolean {
  if (!bodyText.trim()) {
    return false;
  }

  let body: unknown;

  try {
    body = JSON.parse(bodyText);
  } catch {
    return false;
  }

  if (!body || typeof body !== 'object') {
    return false;
  }

  const record = body as {
    messages?: unknown;
    input?: unknown;
  };

  if (
    Array.isArray(record.messages) &&
    messagesContainVisionContent(record.messages)
  ) {
    return true;
  }

  if (Array.isArray(record.input) && inputContainsVisionContent(record.input)) {
    return true;
  }

  return false;
}

function messagesContainVisionContent(messages: unknown[]): boolean {
  return messages.some((message) => {
    if (!message || typeof message !== 'object') {
      return false;
    }

    const content = (message as { content?: unknown }).content;

    if (!Array.isArray(content)) {
      return false;
    }

    return content.some((part) => {
      if (!part || typeof part !== 'object') {
        return false;
      }

      const typed = part as {
        type?: unknown;
        content?: unknown;
      };

      if (typed.type === 'image_url' || typed.type === 'image') {
        return true;
      }

      if (typed.type === 'tool_result' && Array.isArray(typed.content)) {
        return typed.content.some(
          (nested) =>
            nested &&
            typeof nested === 'object' &&
            (nested as { type?: unknown }).type === 'image',
        );
      }

      return false;
    });
  });
}

function inputContainsVisionContent(input: unknown[]): boolean {
  return input.some((item) => {
    if (!item || typeof item !== 'object') {
      return false;
    }

    const content = (item as { content?: unknown }).content;

    if (!Array.isArray(content)) {
      return false;
    }

    return content.some(
      (part) =>
        part &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'input_image',
    );
  });
}

export const inference = new Hono<{ Variables: Variables }>();

inference.use('/jevgrep/*', bodyLimit({ maxSize: 2 * 1024 * 1024 }));

inference.on(['POST', 'GET'], '/:provider/*', async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const method = c.req.method;
  const providerId = c.req.param('provider');
  const pathname = new URL(c.req.url).pathname;
  const logPrefix = `[Inference Gateway:${providerId}]`;

  const auth = c.get('authContext');

  if (!auth || !isRunTokenContext(auth)) {
    return c.json(
      { error: 'The inference gateway requires a task run token' },
      403,
    );
  }

  const taskRun = await db.query.taskRuns.findFirst({
    columns: { id: true, taskId: true },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    return c.json({ error: 'Task run not found for this token' }, 404);
  }

  if (providerId === 'jevgrep') {
    if (
      method !== 'POST' ||
      extractUpstreamPath(pathname, providerId) !== '/v1/systemone'
    ) {
      return c.json({ error: 'Unsupported Jevgrep endpoint' }, 404);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400);
    }
    if (
      !taskRun.taskId ||
      !(await admitTaskInferenceRequest(taskRun.taskId, auth.runId))
    ) {
      return c.json(
        {
          error: {
            code: AGENT_SAFETY_STOP_CODE,
            message: AGENT_SAFETY_STOP_TEXT,
            type: 'invalid_request_error',
          },
        },
        400,
      );
    }
    return evaluateJevgrepRequest(body);
  }

  const provider = getInferenceProvider(providerId);

  if (!provider) {
    return c.json({ error: `Unknown inference provider "${providerId}"` }, 404);
  }

  const upstreamPath = extractUpstreamPath(pathname, providerId);

  if (!isInferencePathAllowed(provider, upstreamPath)) {
    console.warn(
      formatSingleLineLog(`${logPrefix} Rejected disallowed upstream path`, {
        requestId,
        method,
        runId: auth.runId,
        upstreamPath,
      }),
    );

    return c.json(
      {
        error: `Path is not allowed through the ${provider.name} inference gateway`,
      },
      403,
    );
  }

  const search = new URL(c.req.url).search;

  let resolution: GatewayUpstreamResolution;

  try {
    resolution = await resolveGatewayUpstream(provider, upstreamPath, search);
  } catch (error) {
    console.error(
      formatSingleLineLog(`${logPrefix} Failed to resolve provider config`, {
        requestId,
        method,
        runId: auth.runId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    return error instanceof DevLoginInferencePlaceholderError
      ? c.json({ error: error.message }, 503)
      : c.json(
          { error: `Failed to resolve the ${provider.name} configuration` },
          500,
        );
  }

  if (!resolution.ok) {
    return c.json({ error: resolution.error }, resolution.status);
  }

  const { upstreamUrl, headers: injectedHeaders } = resolution.resolved;

  if (providerId === 'opencode-go') {
    injectedHeaders['user-agent'] = [
      ROOMOTE_USER_AGENT_PRODUCT,
      c.req.header('user-agent')?.trim(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  if (providerId === 'github-copilot') {
    injectedHeaders['x-initiator'] =
      c.req.header('x-initiator') === 'agent' ? 'agent' : 'user';
  }

  let requestBody: BodyInit | null = c.req.raw.body;
  let useDuplexHalf = Boolean(c.req.raw.body);

  if (providerId === 'github-copilot' && method === 'POST') {
    const bodyText = await c.req.text();
    requestBody = bodyText;
    useDuplexHalf = false;

    if (copilotRequestBodyHasVisionContent(bodyText)) {
      injectedHeaders['Copilot-Vision-Request'] = 'true';
    }
  }

  if (providerId === ROOMOTE_INFERENCE_PROVIDER_ID && method === 'POST') {
    requestBody = rewriteRoomoteRequestModel(await c.req.text());
    useDuplexHalf = false;
  }

  try {
    if (
      method === 'POST' &&
      (!taskRun.taskId ||
        !(await admitTaskInferenceRequest(taskRun.taskId, auth.runId)))
    ) {
      return c.json(
        {
          error: {
            code: AGENT_SAFETY_STOP_CODE,
            message: AGENT_SAFETY_STOP_TEXT,
            type: 'invalid_request_error',
          },
        },
        400,
      );
    }
    const upstreamResponse = await fetchWithLongLivedStreamDispatcher(
      upstreamUrl,
      {
        method,
        headers: buildUpstreamRequestHeaders(
          c.req.raw.headers,
          injectedHeaders,
        ),
        body: requestBody,
        signal: c.req.raw.signal,
        ...(useDuplexHalf ? { duplex: 'half' as const } : {}),
      },
    );

    if (providerId === 'litellm') {
      recordLiteLlmResponseCost({
        requestId,
        runId: auth.runId,
        headers: upstreamResponse.headers,
      });
    }

    if (!upstreamResponse.ok) {
      console.warn(
        formatSingleLineLog(`${logPrefix} Upstream returned non-OK status`, {
          requestId,
          method,
          runId: auth.runId,
          upstreamPath,
          status: upstreamResponse.status,
          statusText: upstreamResponse.statusText,
          elapsedMs: Date.now() - startedAt,
        }),
      );

      if (
        providerId === ROOMOTE_INFERENCE_PROVIDER_ID &&
        upstreamResponse.status === 402
      ) {
        return c.json(
          {
            error:
              'Roomote inference credits are exhausted. Connect an inference provider to continue.',
          },
          402,
        );
      }
    }

    const responseHeaders = buildInferenceResponseHeaders(
      upstreamResponse.headers,
    );
    const loggedBody = createLoggedProxyResponseBody({
      body: upstreamResponse.body,
      logPrefix: `${logPrefix} Upstream response stream failed`,
      getLogFields: () => ({
        requestId,
        method,
        runId: auth.runId,
        upstreamPath,
        status: upstreamResponse.status,
        elapsedMs: Date.now() - startedAt,
      }),
      trackingContext: {
        route: `inference:${providerId}`,
        method,
        path: pathname,
        requestId,
      },
    });

    return new Response(
      isEventStreamResponse(responseHeaders)
        ? createSseKeepaliveProxyBody({
            body: loggedBody,
            intervalMs: INFERENCE_SSE_KEEPALIVE_INTERVAL_MS,
          })
        : loggedBody,
      {
        status: upstreamResponse.status,
        headers: responseHeaders,
      },
    );
  } catch (error) {
    console.error(
      formatSingleLineLog(`${logPrefix} Upstream fetch failed`, {
        requestId,
        method,
        runId: auth.runId,
        upstreamPath,
        elapsedMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    return c.json({ error: `Failed to reach the ${provider.name} API` }, 502);
  }
});

inference.all('/:provider/*', (c) =>
  c.json({ error: 'Method not allowed' }, 405),
);
