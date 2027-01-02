import { formatLogFields } from '@roomote/types';

import {
  registerLongLivedProxyStream,
  type LongLivedProxyStreamTrackingContext,
} from './long-lived-proxy-stream-registry';
import {
  classifyProxyFailure,
  getProxyFailureErrorFields,
} from './proxy-failure';

type ProxyResponseLogFieldValue = boolean | number | string | undefined;

export function createLoggedProxyResponseBody(options: {
  body: ReadableStream<Uint8Array> | null;
  logPrefix: string;
  getLogFields: () => Record<string, ProxyResponseLogFieldValue>;
  signal?: AbortSignal;
  trackingContext?: LongLivedProxyStreamTrackingContext;
}): ReadableStream<Uint8Array> | null {
  const { body, logPrefix, getLogFields, signal, trackingContext } = options;

  if (!body) {
    return null;
  }

  const reader = body.getReader();
  let released = false;
  let releaseTracking: (() => void) | null = null;

  function releaseReader(): void {
    if (released) {
      return;
    }

    released = true;

    try {
      reader.releaseLock();
    } catch {
      // Ignore release failures from already-closed readers.
    }
  }

  function ensureTrackingStarted(): void {
    if (!trackingContext || releaseTracking) {
      return;
    }

    releaseTracking = registerLongLivedProxyStream(trackingContext);
  }

  function releaseTrackingIfNeeded(): void {
    releaseTracking?.();
    releaseTracking = null;
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        ensureTrackingStarted();
        const { done, value } = await reader.read();

        if (done) {
          releaseTrackingIfNeeded();
          releaseReader();
          controller.close();
          return;
        }

        controller.enqueue(value);
      } catch (error) {
        const classification = classifyProxyFailure(error, signal);
        const message = `${logPrefix} ${formatLogFields({
          ...getLogFields(),
          outcome: classification.outcome,
          retryable: classification.retryable,
          ...getProxyFailureErrorFields(error),
        })}`;

        if (classification.expected) {
          console.debug(message);
        } else {
          console.error(message);
        }

        releaseTrackingIfNeeded();
        releaseReader();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } catch {
        // Ignore cancellation failures when the upstream stream is already gone.
      }

      releaseTrackingIfNeeded();
      releaseReader();
    },
  });
}

const SSE_KEEPALIVE_CHUNK = new TextEncoder().encode(': keepalive\n\n');

const KEEPALIVE_DUE = Symbol('keepalive-due');

function raceKeepaliveTimer<T>(
  pending: Promise<T>,
  intervalMs: number,
): Promise<T | typeof KEEPALIVE_DUE> {
  let timer: NodeJS.Timeout | undefined;
  const due = new Promise<typeof KEEPALIVE_DUE>((resolve) => {
    timer = setTimeout(() => resolve(KEEPALIVE_DUE), intervalMs);
  });

  return Promise.race([pending, due]).finally(() => clearTimeout(timer));
}

export function createSseKeepaliveProxyBody(options: {
  body: ReadableStream<Uint8Array> | null;
  intervalMs: number;
}): ReadableStream<Uint8Array> | null {
  const { body, intervalMs } = options;

  if (!body) {
    return null;
  }

  const reader = body.getReader();
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  let closed = false;

  function releaseReader(): void {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release failures from already-closed readers.
    }
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        pendingRead ??= reader.read();
        const result = await raceKeepaliveTimer(pendingRead, intervalMs);

        if (closed) {
          return;
        }

        if (result === KEEPALIVE_DUE) {
          controller.enqueue(SSE_KEEPALIVE_CHUNK);
          return;
        }

        pendingRead = null;

        if (result.done) {
          closed = true;
          releaseReader();
          controller.close();
          return;
        }

        controller.enqueue(result.value);
      } catch (error) {
        if (closed) {
          return;
        }

        closed = true;
        releaseReader();
        controller.error(error);
      }
    },
    async cancel(reason) {
      closed = true;

      try {
        await reader.cancel(reason);
      } catch {
        // Ignore cancellation failures when the upstream stream is already gone.
      }

      releaseReader();
    },
  });
}
