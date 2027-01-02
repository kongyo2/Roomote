import { configureAuthClientEnv } from '@roomote/auth/client';

import {
  assertSecureWebBoot,
  initializeWebRuntimeEnv,
  installWebSecretProvider,
  rehydrateWebEnv,
} from './env';

type WebRuntimeEnv = ReturnType<typeof initializeWebRuntimeEnv>;

let bootstrapWebRuntimeEnvPromise: Promise<WebRuntimeEnv> | null = null;

async function runBootstrapWebRuntimeEnv(): Promise<WebRuntimeEnv> {
  let webEnv = initializeWebRuntimeEnv();

  if (process.env.NEXT_RUNTIME === 'nodejs') {
    installWebSecretProvider();

    const { initializeDb, bootstrapGeneratedAuthKeypairs } =
      await import('@roomote/db/server');
    await initializeDb(webEnv.DATABASE_URL);

    if (await bootstrapGeneratedAuthKeypairs()) {
      webEnv = rehydrateWebEnv();
    }

    assertSecureWebBoot();
  }

  configureAuthClientEnv({
    nodeEnv: webEnv.NODE_ENV,
    jobAuthPrivateKey:
      webEnv.JOB_AUTH_PRIVATE_KEY || process.env.JOB_AUTH_PRIVATE_KEY,
    jobAuthPublicKey:
      webEnv.JOB_AUTH_PUBLIC_KEY || process.env.JOB_AUTH_PUBLIC_KEY,
    previewAuthPrivateKey:
      webEnv.PREVIEW_AUTH_PRIVATE_KEY || process.env.PREVIEW_AUTH_PRIVATE_KEY,
    previewAuthPublicKey:
      webEnv.PREVIEW_AUTH_PUBLIC_KEY || process.env.PREVIEW_AUTH_PUBLIC_KEY,
  });

  return webEnv;
}

export async function bootstrapWebRuntimeEnv(): Promise<WebRuntimeEnv> {
  bootstrapWebRuntimeEnvPromise ??= runBootstrapWebRuntimeEnv().catch(
    (error) => {
      bootstrapWebRuntimeEnvPromise = null;
      throw error;
    },
  );

  return bootstrapWebRuntimeEnvPromise;
}
