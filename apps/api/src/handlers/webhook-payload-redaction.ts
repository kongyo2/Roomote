import { secretRedactor } from '@roomote/types';

const REDACTED_VALUE = '[REDACTED]';

export function isSensitiveWebhookPayloadKey(key: string): boolean {
  return secretRedactor.isSensitiveKey(key, 'webhook');
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry));
  }

  if (value !== null && typeof value === 'object') {
    const redacted: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value)) {
      redacted[key] =
        isSensitiveWebhookPayloadKey(key) && entry !== null
          ? REDACTED_VALUE
          : redactValue(entry);
    }

    return redacted;
  }

  return value;
}

export function redactWebhookPayload<T>(payload: T): T {
  return redactValue(payload) as T;
}
