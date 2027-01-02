import type {
  FastAgentReply,
  FastAgentReplyHandle,
  FastAgentReplyStream,
} from './fast-agent-conversation';

export const FAST_AGENT_SURFACE_STREAM_START_DELAY_MS = 750;
export const FAST_AGENT_SURFACE_STREAM_INTERVAL_MS = 500;

export function createFastAgentSurfaceReplyStreamer(options: {
  createStream?: () => FastAgentReplyStream;
  startDelayMs?: number;
  intervalMs?: number;
}) {
  const startDelayMs =
    options.startDelayMs ?? FAST_AGENT_SURFACE_STREAM_START_DELAY_MS;
  const intervalMs =
    options.intervalMs ?? FAST_AGENT_SURFACE_STREAM_INTERVAL_MS;
  let stream: FastAgentReplyStream | undefined;
  let sentText = '';
  let latestText = '';
  let latestIncomplete = false;
  let startTimer: NodeJS.Timeout | undefined;
  let appendTimer: NodeJS.Timeout | undefined;
  let lastAppendAtMs = 0;
  let chain: Promise<void> = Promise.resolve();
  let closed = false;
  let disposed = false;
  let closePromise: Promise<void> | undefined;

  const run = (step: () => Promise<void>) => {
    chain = chain
      .then(() => {
        if (!disposed) return step();
      })
      .catch((error) => {
        console.warn(
          `[Fast Agent] Surface reply stream step failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return chain;
  };
  const clearTimers = () => {
    if (startTimer) clearTimeout(startTimer);
    if (appendTimer) clearTimeout(appendTimer);
    startTimer = undefined;
    appendTimer = undefined;
  };
  const appendPending = () => {
    appendTimer = undefined;
    const active = stream;
    if (!active) return;
    if (!latestText.startsWith(sentText)) return;
    const delta = latestText.slice(sentText.length);
    if (!delta) return;
    sentText = latestText;
    lastAppendAtMs = Date.now();
    run(() => active.append(delta));
  };
  const scheduleAppend = () => {
    if (appendTimer || !stream) return;
    const wait = Math.max(0, lastAppendAtMs + intervalMs - Date.now());
    appendTimer = setTimeout(appendPending, wait);
    appendTimer.unref?.();
  };
  const openStream = () => {
    if (stream || !latestIncomplete || !latestText.trim()) return;
    const opened = options.createStream?.();
    if (!opened) return;
    stream = opened;
    sentText = latestText;
    lastAppendAtMs = Date.now();
    const text = latestText;
    run(() => opened.append(text));
  };
  const reset = () => {
    clearTimers();
    const active = stream;
    stream = undefined;
    sentText = '';
    latestText = '';
    latestIncomplete = false;
    return active;
  };
  const abort = (): Promise<void> => {
    const active = reset();
    return active ? run(() => active.abort()) : chain;
  };

  return {
    update(text: string, incomplete: boolean): void {
      if (closed) return;
      const createStream = options.createStream;
      if (!createStream) return;
      latestText = text;
      latestIncomplete = incomplete;
      if (stream) {
        scheduleAppend();
        return;
      }
      if (startTimer) return;
      if (startDelayMs === 0) {
        openStream();
        return;
      }
      startTimer = setTimeout(() => {
        startTimer = undefined;
        openStream();
      }, startDelayMs);
      startTimer.unref?.();
    },
    async deliver(
      reply: FastAgentReply,
    ): Promise<FastAgentReplyHandle | undefined> {
      if (closed) return undefined;
      const active = reset();
      if (!active) return undefined;
      let delivered: FastAgentReplyHandle | undefined;
      await run(async () => {
        delivered = await active.finish(reply);
      });
      return delivered;
    },
    abort,
    close(): Promise<void> {
      closed = true;
      closePromise ??= abort();
      return closePromise;
    },
    dispose(): void {
      closed = disposed = true;
      reset();
    },
  };
}

export type FastAgentSurfaceReplyStreamer = ReturnType<
  typeof createFastAgentSurfaceReplyStreamer
>;
