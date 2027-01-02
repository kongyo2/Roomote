import { randomUUID, timingSafeEqual } from 'node:crypto';

import { Hono } from 'hono';

import {
  generateTrackedNonTaskText,
  NON_TASK_INFERENCE_SURFACES,
} from '@roomote/cloud-agents/server/non-task-provider-usage';
import { Env } from '@roomote/env';

import {
  formatSingleLineLog,
  getInferenceGatewayProvider,
} from '@roomote/types';
import {
  getBrainGatewayToken,
  mapBrainModelName,
  resolveBrainInferenceProvider,
  type ResolvedBrainInference,
} from '@roomote/sdk/server';

import type { Variables } from '../../types';

const LOG_PREFIX = '[Brain Inference]';

export const BRAIN_HELPER_MODEL_ID = 'roomote/helper';

const HELPER_SYNTHESIS_TIMEOUT_MS = 120_000;

const HELPER_SYNTHESIS_DEFAULT_MAX_OUTPUT_TOKENS = 2048;

const BRAIN_ALLOWED_PATHS = new Set([
  '/v1/embeddings',
  '/v1/chat/completions',
  '/v1/responses',
]);

const REQUEST_HEADER_DENYLIST = new Set([
  'authorization',
  'x-api-key',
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

const RESPONSE_HEADER_DENYLIST = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
]);

function presentedToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }

  const match = header.match(/^Bearer\s+(.+)$/i);

  return match?.[1]?.trim() || null;
}

function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);

  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }

  return timingSafeEqual(a, b);
}

async function rewriteBody(
  rawBody: string,
  resolved: ResolvedBrainInference,
): Promise<string> {
  if (!rawBody) {
    return rawBody;
  }

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;

    if (typeof parsed.model !== 'string') {
      return rawBody;
    }

    return JSON.stringify({
      ...parsed,
      model: mapBrainModelName(parsed.model, resolved),
    });
  } catch {
    return rawBody;
  }
}

function resolveLocalUpstream(
  upstreamPath: string,
): { baseUrl: string; apiKey?: string } | null {
  const baseUrl =
    upstreamPath === '/v1/embeddings'
      ? Env.R_BRAIN_EMBEDDINGS_UPSTREAM_URL
      : undefined;

  if (!baseUrl?.trim()) {
    return null;
  }

  return {
    baseUrl: baseUrl.trim().replace(/\/$/, ''),
    apiKey: Env.R_BRAIN_INFERENCE_UPSTREAM_API_KEY?.trim() || undefined,
  };
}

function messageContentText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .flatMap((part) => {
        const record =
          part && typeof part === 'object'
            ? (part as Record<string, unknown>)
            : undefined;

        return typeof record?.text === 'string' ? [record.text] : [];
      })
      .join('\n');
  }

  return '';
}

function toHelperPromptParts(messages: unknown): {
  system: string;
  prompt: string;
} {
  const systemParts: string[] = [];
  const promptParts: string[] = [];

  for (const message of Array.isArray(messages) ? messages : []) {
    const record =
      message && typeof message === 'object'
        ? (message as Record<string, unknown>)
        : undefined;
    const role = typeof record?.role === 'string' ? record.role : 'user';
    const text = messageContentText(record?.content);

    if (!text.trim()) {
      continue;
    }

    if (role === 'system') {
      systemParts.push(text);
    } else if (role === 'user') {
      promptParts.push(text);
    } else {
      promptParts.push(
        `${role.charAt(0).toUpperCase()}${role.slice(1)}: ${text}`,
      );
    }
  }

  return {
    system: systemParts.join('\n\n'),
    prompt: promptParts.join('\n\n'),
  };
}

function jsonResponseInstruction(responseFormat: unknown): string | null {
  const record =
    responseFormat && typeof responseFormat === 'object'
      ? (responseFormat as Record<string, unknown>)
      : undefined;

  if (record?.type === 'json_object') {
    return 'Respond with only valid JSON. No prose, no code fences.';
  }

  if (record?.type === 'json_schema') {
    return `Respond with only valid JSON that conforms to this JSON Schema. No prose, no code fences.\n${JSON.stringify(record.json_schema ?? {})}`;
  }

  return null;
}

function responsesHelperBody(
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  if (
    (Array.isArray(body.tools) && body.tools.length > 0) ||
    body.previous_response_id
  )
    return null;
  if (typeof body.input !== 'string' && !Array.isArray(body.input)) return null;
  const input =
    typeof body.input === 'string'
      ? [{ role: 'user', content: body.input }]
      : Array.isArray(body.input)
        ? body.input
        : [];
  if (
    !input.every((message) => {
      if (!message || typeof message !== 'object') return false;
      if (!['system', 'developer', 'user', 'assistant'].includes(message.role))
        return false;
      if (message.type !== undefined && message.type !== 'message')
        return false;
      if (typeof message.content === 'string') return true;
      return (
        Array.isArray(message.content) &&
        message.content.every((part: unknown) => {
          if (!part || typeof part !== 'object') return false;
          const value = part as Record<string, unknown>;
          return (
            ['input_text', 'output_text'].includes(String(value.type)) &&
            typeof value.text === 'string'
          );
        })
      );
    })
  )
    return null;
  const text =
    body.text && typeof body.text === 'object'
      ? (body.text as Record<string, unknown>)
      : undefined;
  const format =
    text?.format && typeof text.format === 'object'
      ? (text.format as Record<string, unknown>)
      : undefined;
  return {
    ...body,
    messages: [
      ...(typeof body.instructions === 'string'
        ? [{ role: 'system', content: body.instructions }]
        : []),
      ...input.map((message) =>
        message && typeof message === 'object' && message.role === 'developer'
          ? { ...message, role: 'system' }
          : message,
      ),
    ],
    max_tokens: body.max_output_tokens,
    response_format:
      format?.type === 'json_schema'
        ? { type: 'json_schema', json_schema: format }
        : format,
  };
}

export const brainInference = new Hono<{ Variables: Variables }>();

brainInference.post('/*', async (c) => {
  const expectedToken = getBrainGatewayToken();

  if (!expectedToken) {
    return c.json({ error: 'The Brain inference gateway is not enabled' }, 404);
  }

  const presented = presentedToken(c.req.header('authorization'));

  if (!presented || !tokenMatches(presented, expectedToken)) {
    return c.json({ error: 'Invalid Brain gateway token' }, 401);
  }

  const requestUrl = new URL(c.req.url);
  const upstreamPath = requestUrl.pathname.replace(
    /^\/api\/brain\/inference/,
    '',
  );

  if (!BRAIN_ALLOWED_PATHS.has(upstreamPath)) {
    console.warn(
      formatSingleLineLog(`${LOG_PREFIX} Rejected disallowed path`, {
        upstreamPath,
      }),
    );

    return c.json({ error: 'Path is not allowed through this gateway' }, 403);
  }

  let helperOverrideBody: string | undefined;

  const isResponses = upstreamPath === '/v1/responses';
  if (upstreamPath === '/v1/chat/completions' || isResponses) {
    let parsedBody: Record<string, unknown> | undefined;

    try {
      const candidate = JSON.parse(await c.req.text()) as unknown;

      parsedBody =
        candidate && typeof candidate === 'object' && !Array.isArray(candidate)
          ? (candidate as Record<string, unknown>)
          : undefined;
    } catch {
      // Not JSON we understand; the provider path forwards it untouched.
    }

    const answerWithHelperModel = async (body: Record<string, unknown>) => {
      if (body.stream === true) {
        return c.json(
          {
            error:
              'The Brain helper model does not support streaming. Retry without stream.',
          },
          400,
        );
      }

      const helperBody = isResponses ? responsesHelperBody(body) : body;
      if (!helperBody) {
        return c.json(
          {
            error:
              'The Brain helper model supports text-only Responses input without tools or previous responses.',
          },
          400,
        );
      }
      const { system, prompt } = toHelperPromptParts(helperBody.messages);
      const jsonInstruction = jsonResponseInstruction(
        helperBody.response_format,
      );
      const systemWithFormat = [system, jsonInstruction]
        .filter((part): part is string => Boolean(part))
        .join('\n\n');

      try {
        const text = await generateTrackedNonTaskText({
          surface: NON_TASK_INFERENCE_SURFACES.brainSynthesis,
          modelRole: 'small',
          system: systemWithFormat || undefined,
          prompt,
          maxOutputTokens:
            typeof helperBody.max_tokens === 'number' &&
            Number.isFinite(helperBody.max_tokens) &&
            helperBody.max_tokens > 0
              ? helperBody.max_tokens
              : HELPER_SYNTHESIS_DEFAULT_MAX_OUTPUT_TOKENS,
          timeoutMs: HELPER_SYNTHESIS_TIMEOUT_MS,
        });

        if (isResponses) {
          return c.json({
            id: `resp_${randomUUID()}`,
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            status: 'completed',
            model: BRAIN_HELPER_MODEL_ID,
            error: null,
            incomplete_details: null,
            output: [
              {
                id: `msg_${randomUUID()}`,
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [{ type: 'output_text', text, annotations: [] }],
              },
            ],
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          });
        }
        return c.json({
          id: `brain-helper-${randomUUID()}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: BRAIN_HELPER_MODEL_ID,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: text },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      } catch (error) {
        const detail = (
          error instanceof Error ? error.message : String(error)
        ).replace(/\s+/g, ' ');

        console.warn(
          formatSingleLineLog(`${LOG_PREFIX} Helper synthesis failed`, {
            error: detail,
          }),
        );

        return c.json({ error: 'Brain helper-model synthesis failed' }, 502);
      }
    };

    if (parsedBody?.model === BRAIN_HELPER_MODEL_ID) {
      const overrideModel = Env.R_BRAIN_MODEL?.trim();

      if (overrideModel) {
        helperOverrideBody = JSON.stringify({
          ...parsedBody,
          model: overrideModel,
        });
      } else {
        return answerWithHelperModel(parsedBody);
      }
    } else if (parsedBody && !(await resolveBrainInferenceProvider())) {
      return answerWithHelperModel(parsedBody);
    }
  }

  const localUpstream = resolveLocalUpstream(upstreamPath);

  if (localUpstream) {
    const headers = new Headers();

    for (const [name, value] of c.req.raw.headers.entries()) {
      if (!REQUEST_HEADER_DENYLIST.has(name.toLowerCase())) {
        headers.set(name, value);
      }
    }

    if (localUpstream.apiKey) {
      headers.set('authorization', `Bearer ${localUpstream.apiKey}`);
    }

    let upstream: Response;

    try {
      upstream = await fetch(
        `${localUpstream.baseUrl}${upstreamPath}${requestUrl.search}`,
        { method: 'POST', headers, body: await c.req.text() },
      );
    } catch (error) {
      console.warn(
        formatSingleLineLog(`${LOG_PREFIX} Local upstream request failed`, {
          upstreamPath,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

      return c.json({ error: 'Brain inference upstream is unreachable' }, 502);
    }

    if (!upstream.ok) {
      console.warn(
        formatSingleLineLog(`${LOG_PREFIX} Local upstream returned an error`, {
          upstreamPath,
          status: upstream.status,
        }),
      );
    }

    const responseHeaders = new Headers();

    for (const [name, value] of upstream.headers.entries()) {
      if (!RESPONSE_HEADER_DENYLIST.has(name.toLowerCase())) {
        responseHeaders.set(name, value);
      }
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  const resolved = await resolveBrainInferenceProvider();

  if (!resolved) {
    return c.json(
      {
        error:
          'No model provider is configured for this deployment. Add a provider key in Settings to enable the Brain.',
      },
      503,
    );
  }

  const provider = getInferenceGatewayProvider(resolved.providerId);

  if (!provider?.authHeader) {
    console.error(
      formatSingleLineLog(`${LOG_PREFIX} Provider is not proxyable`, {
        providerId: resolved.providerId,
      }),
    );

    return c.json({ error: 'Brain inference provider is unavailable' }, 500);
  }

  const headers = new Headers();

  for (const [name, value] of c.req.raw.headers.entries()) {
    if (!REQUEST_HEADER_DENYLIST.has(name.toLowerCase())) {
      headers.set(name, value);
    }
  }

  headers.set(
    provider.authHeader.name,
    provider.authHeader.scheme === 'bearer'
      ? `Bearer ${resolved.apiKey}`
      : resolved.apiKey,
  );

  const body = await rewriteBody(
    helperOverrideBody ?? (await c.req.text()),
    resolved,
  );
  const startedAt = Date.now();

  let upstream: Response;

  try {
    upstream = await fetch(
      `${provider.upstreamBaseUrl}${upstreamPath}${requestUrl.search}`,
      {
        method: 'POST',
        headers,
        body,
      },
    );
  } catch (error) {
    console.warn(
      formatSingleLineLog(`${LOG_PREFIX} Upstream request failed`, {
        providerId: resolved.providerId,
        upstreamPath,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    return c.json({ error: 'Brain inference upstream is unreachable' }, 502);
  }

  if (!upstream.ok) {
    console.warn(
      formatSingleLineLog(`${LOG_PREFIX} Upstream returned an error`, {
        providerId: resolved.providerId,
        upstreamPath,
        status: upstream.status,
        durationMs: Date.now() - startedAt,
      }),
    );
  }

  const responseHeaders = new Headers();

  for (const [name, value] of upstream.headers.entries()) {
    if (!RESPONSE_HEADER_DENYLIST.has(name.toLowerCase())) {
      responseHeaders.set(name, value);
    }
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
});
