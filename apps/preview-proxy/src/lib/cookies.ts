import { getCachedPreviewRuntimeConfig } from '../services/runtime-config';

export async function getBaseDomain(): Promise<string> {
  try {
    const resolvedPreviewRuntimeConfig = await getCachedPreviewRuntimeConfig();
    const baseUrl = resolvedPreviewRuntimeConfig.effective.previewProxyBaseUrl;

    if (!baseUrl) {
      return '';
    }

    const url = new URL(baseUrl);
    return url.hostname;
  } catch {
    return '';
  }
}

export async function getCookieDomain(): Promise<string | undefined> {
  const baseDomain = await getBaseDomain();
  if (baseDomain && !baseDomain.includes('localhost')) {
    return `.${baseDomain}`;
  }
  return undefined;
}

interface SetCookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  maxAge?: number;
  path?: string;
  domain?: string;
  partitioned?: boolean;
}

export function buildSetCookieHeader(
  name: string,
  value: string,
  options: SetCookieOptions,
): string {
  const parts = [`${name}=${value}`];

  if (options.path) {
    parts.push(`Path=${options.path}`);
  }
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${options.maxAge}`);
  }
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  if (options.sameSite) {
    parts.push(`SameSite=${options.sameSite}`);
  }
  if (options.partitioned) {
    parts.push('Partitioned');
  }

  return parts.join('; ');
}
