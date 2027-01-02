const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
const OPENROUTER_KEY_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

export const OPENROUTER_OAUTH_VERIFIER_COOKIE = 'openrouter-oauth-verifier';
export const OPENROUTER_OAUTH_COOKIE_PATH = '/api/openrouter-oauth';
export const OPENROUTER_OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;

export function buildOpenRouterAuthorizationUrl({
  callbackUrl,
  codeChallenge,
}: {
  callbackUrl: string;
  codeChallenge: string;
}): string {
  const authUrl = new URL(OPENROUTER_AUTH_URL);
  authUrl.searchParams.set('callback_url', callbackUrl);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  return authUrl.toString();
}

export async function exchangeOpenRouterCodeForApiKey({
  code,
  codeVerifier,
}: {
  code: string;
  codeVerifier: string;
}): Promise<string> {
  const response = await fetch(OPENROUTER_KEY_EXCHANGE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      code,
      code_verifier: codeVerifier,
      code_challenge_method: 'S256',
    }),
  });

  if (!response.ok) {
    throw new Error(
      `OpenRouter key exchange failed with status ${response.status}`,
    );
  }

  const payload: unknown = await response.json();
  const key =
    payload && typeof payload === 'object' && 'key' in payload
      ? (payload as { key: unknown }).key
      : undefined;

  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new Error('OpenRouter key exchange returned no API key');
  }

  return key.trim();
}
