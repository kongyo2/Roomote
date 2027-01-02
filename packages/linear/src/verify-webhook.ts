import { createHmac, timingSafeEqual } from 'crypto';

export function verifyLinearWebhookSignature(
  rawBody: string | Buffer,
  signature: string,
  secret: string,
): boolean {
  if (!signature || !secret) {
    console.warn('[verifyLinearWebhookSignature] Missing signature or secret');
    return false;
  }

  try {
    const body = typeof rawBody === 'string' ? rawBody : rawBody.toString();

    const hmac = createHmac('sha256', secret);
    hmac.update(body);
    const expectedSignature = hmac.digest('hex');

    const signatureBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expectedSignature, 'hex');

    if (signatureBuffer.length !== expectedBuffer.length) {
      console.warn('[verifyLinearWebhookSignature] Signature length mismatch');
      return false;
    }

    const isValid = timingSafeEqual(signatureBuffer, expectedBuffer);

    if (!isValid) {
      console.warn('[verifyLinearWebhookSignature] Signature mismatch');
    }

    return isValid;
  } catch (error) {
    console.error(
      '[verifyLinearWebhookSignature] Error verifying signature:',
      error,
    );
    return false;
  }
}

export function isWebhookTimestampValid(
  timestamp: number,
  maxAgeMs: number = 5 * 60 * 1000,
  maxFutureMs: number = 60 * 1000,
): boolean {
  const now = Date.now();
  const age = now - timestamp;

  if (age < -maxFutureMs) {
    console.warn(
      `[isWebhookTimestampValid] Webhook timestamp is too far in the future: ${-age}ms > ${maxFutureMs}ms`,
    );
    return false;
  }

  if (age > maxAgeMs) {
    console.warn(
      `[isWebhookTimestampValid] Webhook timestamp is too old: ${age}ms > ${maxAgeMs}ms`,
    );
    return false;
  }

  return true;
}
