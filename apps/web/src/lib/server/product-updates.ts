import { Env } from './env';

const REQUEST_TIMEOUT_MS = 5_000;

type ProductUpdatesSource = 'setup' | 'onboarding';

/** Whether this deployment can deliver product-update subscriptions. */
export function areProductUpdatesAvailable(): boolean {
  return Boolean(Env.R_PING_BASE_URL) && Env.APP_ENV === 'production';
}

/** Sends opt-in subscriptions separately from anonymous telemetry. */
export async function subscribeToProductUpdates(
  email: string | null,
  source: ProductUpdatesSource,
): Promise<void> {
  const pingBaseUrl = Env.R_PING_BASE_URL;
  if (!email || !pingBaseUrl || !areProductUpdatesAvailable()) {
    return;
  }

  try {
    await fetch(`${pingBaseUrl.replace(/\/+$/, '')}/v1/emails/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, source }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Subscription delivery must not affect onboarding completion.
  }
}
