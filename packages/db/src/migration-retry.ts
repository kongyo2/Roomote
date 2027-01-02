const CONNECTION_ERROR_CODES = new Set([
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  '08000',
  '08003',
  '08006',
  '57P01',
  '57P02',
  '57P03',
]);

const NULL_SOCKET_WRITE_PATTERN =
  /Cannot read properties of null \(reading 'write'\)|null is not an object \(evaluating 'socket\.write'\)/;

export function isRetryableConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const code = (error as { code?: unknown }).code;

  if (typeof code === 'string' && CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }

  if (
    error instanceof TypeError &&
    NULL_SOCKET_WRITE_PATTERN.test(error.message)
  ) {
    return true;
  }

  return false;
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string'
      ? `${code}: ${error.message}`
      : error.message;
  }

  return String(error);
}

interface RetryOptions {
  maxAttempts: number;
  delayMs: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (error: unknown, attempt: number, maxAttempts: number) => void;
}

export async function retryOnConnectionError<T>(
  attempt: () => Promise<T>,
  { maxAttempts, delayMs, sleep = defaultSleep, onRetry }: RetryOptions,
): Promise<T> {
  for (let attemptNumber = 1; ; attemptNumber++) {
    try {
      return await attempt();
    } catch (error) {
      if (attemptNumber >= maxAttempts || !isRetryableConnectionError(error)) {
        throw error;
      }

      onRetry?.(error, attemptNumber, maxAttempts);
      await sleep(delayMs * attemptNumber);
    }
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
