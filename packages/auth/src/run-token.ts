import jwt from 'jsonwebtoken';
import { z } from 'zod';

import {
  type RunTokenPayload,
  type RunTokenContext,
  runTokenPayloadSchema,
} from '@roomote/types';

import {
  getJobAuthPrivateKey,
  getJobAuthPublicKey,
  isAuthClientTestEnv,
} from './client-runtime';
import {
  decodeEs256PrivateKeyPem,
  decodeEs256PublicKeyPem,
} from './decode-es256-key';

const ISSUER = 'rcc';

export const MAX_RUN_TOKEN_TIMEOUT_MS = 5 * 60 * 60 * 1_000;

export const runTokenTimeoutMsSchema = z
  .number()
  .positive()
  .max(MAX_RUN_TOKEN_TIMEOUT_MS);

const compatibleRunTokenPayloadSchema = runTokenPayloadSchema.extend({
  r: runTokenPayloadSchema.shape.r.extend({
    t: z.union([z.literal('run'), z.literal('cj')]),
  }),
});

export const createRunTokenOptionsSchema = z.object({
  runId: z.number(),
  userId: z.string().nullable(),
  timeoutMs: runTokenTimeoutMsSchema,
});

export type CreateRunTokenOptions = z.infer<typeof createRunTokenOptionsSchema>;

interface ValidateRunTokenOptions {
  ignoreExpiration?: boolean;
}

export async function createRunToken({
  runId,
  userId,
  timeoutMs,
}: CreateRunTokenOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const gracePeriod = 5 * 60;
  const clockSkewGrace = 30;

  const payload: RunTokenPayload = {
    iss: ISSUER,
    sub: runId.toString(),
    exp: now + Math.floor(timeoutMs / 1000) + gracePeriod,
    iat: now,
    nbf: now - clockSkewGrace,
    v: 1,
    r: {
      ...(userId ? { u: userId } : {}),
      t: 'run',
    },
  };

  const privateKey = decodeEs256PrivateKeyPem(
    getJobAuthPrivateKey(),
    'JOB_AUTH_PRIVATE_KEY',
  );

  return jwt.sign(payload, privateKey, { algorithm: 'ES256' });
}

export async function validateRunToken(
  token: string,
  options: ValidateRunTokenOptions = {},
): Promise<RunTokenContext> {
  const publicKey = decodeEs256PublicKeyPem(
    getJobAuthPublicKey(),
    'JOB_AUTH_PUBLIC_KEY',
  );

  const rawPayload = jwt.verify(token, publicKey, {
    algorithms: ['ES256'],
    clockTolerance: 60,
    ignoreExpiration: options.ignoreExpiration === true,
    ignoreNotBefore: isAuthClientTestEnv(),
    issuer: ISSUER,
  });

  const parseResult = compatibleRunTokenPayloadSchema.safeParse(rawPayload);

  if (!parseResult.success) {
    const validationErrors = parseResult.error.issues
      .map((err) => `${err.path.join('.')}: ${err.message}`)
      .join(', ');

    throw new Error(`Invalid run token structure: ${validationErrors}`);
  }

  const payload = parseResult.data;

  return {
    runId: Number(payload.sub),
    userId: payload.r.u ?? null,
    principal: payload.r.u ? 'user' : 'deployment',
    tokenType: 'run',
    version: payload.v,
  };
}
