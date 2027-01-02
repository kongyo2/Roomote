import { createHmac, timingSafeEqual } from 'node:crypto';

import { Env } from '@roomote/env';

const TOKEN_VERSION = 'v1';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type AgentMailRuiAnswerTokenPayload = {
  conversationId: string;
  requestId: string;
  questionId: string;
  optionIndex: number;
  userId: string;
  expiresAtMs: number;
};

function signingKey(): Buffer {
  return createHmac('sha256', Env.ARTIFACT_SIGNING_KEY)
    .update('agentmail-rui-answer')
    .digest();
}

function signPayload(encodedPayload: string): string {
  return createHmac('sha256', signingKey())
    .update(`${TOKEN_VERSION}.${encodedPayload}`)
    .digest('base64url');
}

export function buildAgentMailRuiAnswerToken(
  payload: Omit<AgentMailRuiAnswerTokenPayload, 'expiresAtMs'> & {
    expiresAtMs?: number;
  },
): string {
  const fullPayload: AgentMailRuiAnswerTokenPayload = {
    ...payload,
    expiresAtMs: payload.expiresAtMs ?? Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString(
    'base64url',
  );
  return `${TOKEN_VERSION}.${encoded}.${signPayload(encoded)}`;
}

export function verifyAgentMailRuiAnswerToken(
  token: string,
): AgentMailRuiAnswerTokenPayload | null {
  const [version, encoded, signature] = token.split('.');
  if (version !== TOKEN_VERSION || !encoded || !signature) {
    return null;
  }

  const expected = signPayload(encoded);
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(signature);
  if (
    expectedBuffer.length !== actualBuffer.length ||
    !timingSafeEqual(expectedBuffer, actualBuffer)
  ) {
    return null;
  }

  let payload: AgentMailRuiAnswerTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (
    typeof payload.conversationId !== 'string' ||
    typeof payload.requestId !== 'string' ||
    typeof payload.questionId !== 'string' ||
    typeof payload.optionIndex !== 'number' ||
    typeof payload.userId !== 'string' ||
    typeof payload.expiresAtMs !== 'number' ||
    payload.expiresAtMs < Date.now()
  ) {
    return null;
  }

  return payload;
}

export function buildAgentMailRuiAnswerUrl(token: string): string {
  const url = new URL('/api/webhooks/agentmail/answer', Env.R_APP_URL);
  url.searchParams.set('token', token);
  return url.toString();
}
