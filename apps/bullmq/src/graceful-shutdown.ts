import {
  drainAndAbortFastAgentTurns,
  FastAgentProcessShutdownError,
  resolveFastAgentShutdownDrainMs,
  type FastAgentShutdownDrainDeps,
} from '@roomote/cloud-agents/server';

const DEFAULT_FAST_AGENT_WORKER_CLOSE_TIMEOUT_MS = 5_000;

export function resolveBullMqShutdownDrainMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return resolveFastAgentShutdownDrainMs(
    ['R_BULLMQ_SHUTDOWN_DRAIN_MS', 'R_API_SHUTDOWN_DRAIN_MS'],
    env,
  );
}

type Closeable = { close: () => Promise<void> };

type BullMqShutdownOptions = FastAgentShutdownDrainDeps & {
  fastAgentWorker: Closeable;
  closeRemaining: () => Promise<void>;
  drainMs?: number;
  workerCloseTimeoutMs?: number;
  exitProcess?: (code?: number) => never;
  logError?: (...args: Parameters<typeof console.error>) => void;
  logWarn?: (...args: Parameters<typeof console.warn>) => void;
  logInfo?: (...args: Parameters<typeof console.log>) => void;
};

function waitWithTimeout(promise: Promise<void>, timeoutMs: number) {
  return new Promise<'closed' | 'timeout'>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs);
    timer.unref();
    void promise.then(() => {
      clearTimeout(timer);
      resolve('closed');
    });
  });
}

export async function gracefullyShutdownBullMq(
  signal: NodeJS.Signals,
  {
    abortTurns,
    beginDrain,
    waitForTurns,
    fastAgentWorker,
    closeRemaining,
    drainMs = resolveBullMqShutdownDrainMs(),
    workerCloseTimeoutMs = DEFAULT_FAST_AGENT_WORKER_CLOSE_TIMEOUT_MS,
    exitProcess = process.exit,
    logError = (...args) => console.error(...args),
    logWarn = (...args) => console.warn(...args),
    logInfo = (...args) => console.log(...args),
  }: BullMqShutdownOptions,
): Promise<void> {
  logInfo('[Shutdown] Starting graceful shutdown...');
  const reason = new FastAgentProcessShutdownError(signal);
  let workerClosed: Promise<void> = Promise.resolve();
  await drainAndAbortFastAgentTurns(
    {
      reason,
      drainMs,
      service: 'bullmq',
      logWarn,
      onDrainStarted: () => {
        workerClosed = fastAgentWorker.close().catch((error) => {
          logError(
            '[bullmq] Failed to close the Fast parent event worker',
            error,
          );
        });
      },
    },
    { abortTurns, beginDrain, waitForTurns },
  );
  if (
    (await waitWithTimeout(workerClosed, workerCloseTimeoutMs)) === 'timeout'
  ) {
    logWarn(
      `[bullmq] Fast parent event worker did not close within ${workerCloseTimeoutMs}ms of the abort; continuing shutdown.`,
    );
  }
  try {
    await closeRemaining();
  } catch (error) {
    logError('[Shutdown] Error during shutdown:', error);
  }
  exitProcess(0);
}

export function installBullMqGracefulShutdown(
  options: BullMqShutdownOptions,
): () => void {
  let shuttingDown = false;
  const handlers = new Map<NodeJS.Signals, () => void>();

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    const handler = () => {
      if (shuttingDown) {
        (options.exitProcess ?? process.exit)(1);
        return;
      }
      shuttingDown = true;
      void gracefullyShutdownBullMq(signal, options);
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }

  return () => {
    for (const [signal, handler] of handlers) {
      process.off(signal, handler);
    }
  };
}
