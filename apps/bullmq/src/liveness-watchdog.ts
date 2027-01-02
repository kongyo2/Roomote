import type { Worker } from 'bullmq';

export const BULLMQ_WATCHDOG_STALE_MS = 5 * 60 * 1000;
const BULLMQ_WATCHDOG_INTERVAL_MS = 60 * 1000;

type WatchedWorker = Pick<Worker, 'on' | 'off'>;

export function startBullMqLivenessWatchdog(input: {
  worker: WatchedWorker;
  redisStatus: () => string;
  staleMs?: number;
  intervalMs?: number;
  now?: () => number;
  exitProcess?: (code: number) => void;
  onStale?: (details: { idleMs: number; staleMs: number }) => void;
  logError?: (...args: Parameters<typeof console.error>) => void;
}): { stop: () => void } {
  const now = input.now ?? Date.now;
  const staleMs = input.staleMs ?? BULLMQ_WATCHDOG_STALE_MS;
  const intervalMs = input.intervalMs ?? BULLMQ_WATCHDOG_INTERVAL_MS;
  const exitProcess =
    input.exitProcess ?? ((code: number) => process.exit(code));
  const logError = input.logError ?? ((...args) => console.error(...args));

  let lastProgressAt = now();
  const recordProgress = () => {
    lastProgressAt = now();
  };
  input.worker.on('completed', recordProgress);
  input.worker.on('failed', recordProgress);

  const timer = setInterval(() => {
    if (input.redisStatus() !== 'ready') {
      return;
    }
    const idleMs = now() - lastProgressAt;
    if (idleMs <= staleMs) {
      return;
    }
    logError(
      `[liveness-watchdog] scheduler worker finished no job for ${Math.round(idleMs / 1000)}s while Redis is ready; exiting so the platform restarts this process`,
    );
    input.onStale?.({ idleMs, staleMs });
    clearInterval(timer);
    exitProcess(1);
  }, intervalMs);
  timer.unref();

  return {
    stop: () => {
      clearInterval(timer);
      input.worker.off('completed', recordProgress);
      input.worker.off('failed', recordProgress);
    },
  };
}
