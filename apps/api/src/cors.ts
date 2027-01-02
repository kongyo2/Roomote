import { Env } from '@roomote/env';

function buildAllowedApiOrigins(): Set<string> {
  const origins = new Set<string>();
  for (const url of [Env.R_APP_URL, Env.R_PUBLIC_URL]) {
    if (!url) {
      continue;
    }
    try {
      origins.add(new URL(url).origin);
    } catch {
      // Ignore malformed configured URLs.
    }
  }
  return origins;
}

const ALLOWED_API_ORIGINS = buildAllowedApiOrigins();

export function resolveApiCorsOrigin(origin: string): string | null {
  if (!origin) {
    return origin;
  }
  if (Env.APP_ENV === 'development') {
    return origin;
  }
  return ALLOWED_API_ORIGINS.has(origin) ? origin : null;
}
