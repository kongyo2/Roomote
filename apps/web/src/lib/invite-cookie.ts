export const INVITE_COOKIE_NAME = 'roomote-invite';

export function readInviteTokenFromDocumentCookie(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }

  for (const part of document.cookie.split(';')) {
    const [name, ...valueParts] = part.trim().split('=');

    if (name === INVITE_COOKIE_NAME) {
      const value = valueParts.join('=').trim();

      return value ? decodeURIComponent(value) : null;
    }
  }

  return null;
}
