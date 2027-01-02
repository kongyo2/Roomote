import type { NextRequest } from 'next/server';

import { Env } from './env';
import { getPublicAppUrl } from './get-public-app-url';

const INTERNAL_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::]',
  '[::1]',
]);

export function getCallbackHost(request: NextRequest) {
  const url = new URL(request.url);

  if (INTERNAL_HOSTNAMES.has(url.hostname)) {
    const publicUrl = getPublicAppUrl(Env);
    return `${publicUrl}${url.pathname}${url.search}`;
  }

  return request.url;
}
