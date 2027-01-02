import jwt from 'jsonwebtoken';
import { z } from 'zod';

import {
  type PreviewTokenPayload,
  type PreviewTokenContext,
  previewTokenPayloadSchema,
} from '@roomote/types';

import {
  getPreviewAuthPrivateKey,
  getPreviewAuthPublicKey,
  isAuthClientTestEnv,
} from './client-runtime';
import {
  decodeEs256PrivateKeyPem,
  decodeEs256PublicKeyPem,
} from './decode-es256-key';

const ISSUER = 'rcc';
const PREVIEW_KEY_ID = 'preview-v1';

export const createPreviewTokenOptionsSchema = z.object({
  userId: z.string(),
  timeoutSeconds: z.number().optional(),
});

export type CreatePreviewTokenOptions = z.infer<
  typeof createPreviewTokenOptionsSchema
>;

export async function createPreviewToken({
  userId,
  timeoutSeconds = 3600,
}: CreatePreviewTokenOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const gracePeriod = 5 * 60;
  const clockSkewGrace = 30;

  const payload: PreviewTokenPayload = {
    iss: ISSUER,
    sub: 'preview',
    exp: now + timeoutSeconds + gracePeriod,
    iat: now,
    nbf: now - clockSkewGrace,
    v: 1,
    r: {
      u: userId,
      t: 'pt',
    },
  };

  const privateKey = decodeEs256PrivateKeyPem(
    getPreviewAuthPrivateKey(),
    'PREVIEW_AUTH_PRIVATE_KEY',
  );

  return jwt.sign(payload, privateKey, {
    algorithm: 'ES256',
    keyid: PREVIEW_KEY_ID,
  });
}

export async function validatePreviewToken(
  token: string,
): Promise<PreviewTokenContext> {
  const publicKey = decodeEs256PublicKeyPem(
    getPreviewAuthPublicKey(),
    'PREVIEW_AUTH_PUBLIC_KEY',
  );

  const rawPayload = jwt.verify(token, publicKey, {
    algorithms: ['ES256'],
    clockTolerance: 60,
    ignoreNotBefore: isAuthClientTestEnv(),
    issuer: ISSUER,
  });

  const parseResult = previewTokenPayloadSchema.safeParse(rawPayload);

  if (!parseResult.success) {
    const validationErrors = parseResult.error.issues
      .map((err) => `${err.path.join('.')}: ${err.message}`)
      .join(', ');

    throw new Error(`Invalid preview token structure: ${validationErrors}`);
  }

  const payload = parseResult.data;

  return {
    userId: payload.r.u,
    tokenType: payload.r.t,
    version: payload.v,
  };
}
