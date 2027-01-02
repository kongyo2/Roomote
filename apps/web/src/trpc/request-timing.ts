import { logger } from '@/lib/server/logger';

const DEFAULT_SLOW_PROCEDURE_LOG_MS = 250;
const SLOW_PROCEDURE_LOG_MS_ENV_KEY = 'R_SLOW_PROCEDURE_LOG_MS';

const PROCEDURE_NAME_DISALLOWED = /[^A-Za-z0-9._-]/g;
const MAX_PROCEDURE_LIST_CHARS = 200;

function formatMs(value: number): string {
  return String(Math.round(value * 10) / 10);
}

function sanitizeProcedureName(name: string): string {
  return name.replace(PROCEDURE_NAME_DISALLOWED, '');
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function getSlowProcedureLogThresholdMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[SLOW_PROCEDURE_LOG_MS_ENV_KEY]?.trim();

  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_SLOW_PROCEDURE_LOG_MS;
  }

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) ? parsed : DEFAULT_SLOW_PROCEDURE_LOG_MS;
}

function logProcedureTiming({
  path,
  durationMs,
  ok,
}: {
  path: string;
  durationMs: number;
  ok: boolean;
}): void {
  if (durationMs < getSlowProcedureLogThresholdMs()) {
    return;
  }

  logger.info(
    `[procedure-timing] procedure=${sanitizeProcedureName(path)} ms=${formatMs(durationMs)} ok=${ok}`,
  );
}

export async function withProcedureTiming<TResult extends { ok: boolean }>(
  path: string,
  next: () => Promise<TResult>,
): Promise<TResult> {
  const startedAt = performance.now();

  try {
    const result = await next();

    logProcedureTiming({
      path,
      durationMs: performance.now() - startedAt,
      ok: result.ok,
    });

    return result;
  } catch (error) {
    logProcedureTiming({
      path,
      durationMs: performance.now() - startedAt,
      ok: false,
    });

    throw error;
  }
}

export function describeRequestProcedures(url: URL): {
  procedures: string;
  batch: number;
} {
  const trailing = url.pathname.split('/api/trpc/')[1] ?? '';
  const names = trailing
    .split(',')
    .map((name) => sanitizeProcedureName(safeDecode(name)))
    .filter((name) => name.length > 0);

  if (names.length === 0) {
    return { procedures: 'none', batch: 0 };
  }

  const joined = names.join(',');

  return {
    procedures:
      joined.length > MAX_PROCEDURE_LIST_CHARS
        ? `${names.length}-procedures`
        : joined,
    batch: names.length,
  };
}

export function buildAuthServerTiming(authMs: number | null): string | null {
  return authMs === null ? null : `auth;dur=${formatMs(authMs)}`;
}

export function buildHandlerServerTiming(handlerMs: number): string {
  return `handler;dur=${formatMs(handlerMs)}`;
}

export function withResponseCompletionTiming(
  response: Response,
  onComplete: () => void,
): Response {
  const body = response.body;

  if (!body) {
    onComplete();
    return response;
  }

  let settled = false;

  const finish = () => {
    if (settled) {
      return;
    }

    settled = true;

    try {
      onComplete();
    } catch {
      // Instrumentation must never break the response stream.
    }
  };

  try {
    const reader = body.getReader();

    const measured = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();

          if (done) {
            controller.close();
            finish();
            return;
          }

          controller.enqueue(value);
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      },
    });

    return new Response(measured, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch {
    finish();
    return response;
  }
}

export function logRequestTiming({
  path,
  procedures,
  batch,
  authMs,
  handlerMs,
  totalMs,
  status,
}: {
  path: string;
  procedures: string;
  batch: number;
  authMs: number | null;
  handlerMs: number;
  totalMs: number;
  status: number;
}): void {
  logger.info(
    `[request-timing] path=${path} procedures=${procedures} auth=${
      authMs === null ? 'n/a' : formatMs(authMs)
    } handler=${formatMs(handlerMs)} status=${status} batch=${batch} total=${formatMs(totalMs)}`,
  );
}
