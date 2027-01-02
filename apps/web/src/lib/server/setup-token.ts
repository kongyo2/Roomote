import { timingSafeEqual } from 'node:crypto';

import { Env } from './env';
import { resolveAppEnv } from '../app-env';

function safeEquals(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);

  if (aBuffer.length !== bBuffer.length) {
    return false;
  }

  return timingSafeEqual(aBuffer, bBuffer);
}

function isTokenlessBootstrapAllowed(): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    resolveAppEnv(process.env) === 'development'
  );
}

export function isSetupTokenRequired(): boolean {
  return Boolean(Env.SETUP_TOKEN) || !isTokenlessBootstrapAllowed();
}

export function isSetupTokenValid(setupToken: string | undefined): boolean {
  const requiredToken = Env.SETUP_TOKEN;

  if (!requiredToken) {
    return isTokenlessBootstrapAllowed();
  }

  return setupToken != null && safeEquals(setupToken, requiredToken);
}

export function assertSetupTokenValid(setupToken: string | undefined): void {
  if (!isSetupTokenValid(setupToken)) {
    throw new Error(
      'A valid setup token is required. Use the setup link printed by the installer, or read SETUP_TOKEN from the deployment env file.',
    );
  }
}
