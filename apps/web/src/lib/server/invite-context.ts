import { AsyncLocalStorage } from 'node:async_hooks';

import { INVITE_COOKIE_NAME } from '../invite-cookie';

export { INVITE_COOKIE_NAME };

type InviteRequestContext = {
  inviteToken: string | null;
};

const inviteContextStorage = new AsyncLocalStorage<InviteRequestContext>();

export function extractInviteTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get('cookie');

  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const [name, ...valueParts] = part.trim().split('=');

    if (name === INVITE_COOKIE_NAME) {
      const value = valueParts.join('=').trim();

      return value ? decodeURIComponent(value) : null;
    }
  }

  return null;
}

export function runWithInviteContext<T>(
  inviteToken: string | null,
  callback: () => T,
): T {
  return inviteContextStorage.run({ inviteToken }, callback);
}

async function getInviteTokenFromCookies(): Promise<string | null> {
  try {
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    const value = cookieStore.get(INVITE_COOKIE_NAME)?.value;

    return value ? decodeURIComponent(value) : null;
  } catch {
    return null;
  }
}

export async function getRequestInviteToken(): Promise<string | null> {
  const store = inviteContextStorage.getStore();

  if (store) {
    return store.inviteToken;
  }

  return getInviteTokenFromCookies();
}
