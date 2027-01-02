import {
  ACP_ENVELOPE_EVENT_TYPES,
  ACP_LOGICAL_EVENT_ID_KEY,
  buildAcpLogicalEventId,
  inferAcpMessageKind,
  type AcpMessage,
} from '@roomote/types';
import { getRedis } from '@roomote/redis';

export const FAST_AGENT_REPLY_STREAM_CHANNEL_PREFIX = 'fast-agent:reply-stream';

export function getFastAgentReplyStreamChannel(conversationId: string) {
  return `${FAST_AGENT_REPLY_STREAM_CHANNEL_PREFIX}:${conversationId}`;
}

export type FastAgentReplyChunk = {
  eventId: string;
  sessionId: string | null;
  turnId: string | null;
  fastTurnId?: string;
  ts: number;
  text: string;
};

export type FastAgentSessionRefresh = {
  type: 'task_report_admitted';
  eventId: string;
  taskId: string;
  admittedAtMs: number;
  publishedAtMs: number;
};

export type FastAgentSessionStreamEvent = AcpMessage | FastAgentSessionRefresh;

export function buildFastAgentReplyChunkEvent(
  chunk: FastAgentReplyChunk,
): AcpMessage {
  const eventType = ACP_ENVELOPE_EVENT_TYPES.AssistantMessageChunk;
  const logicalEventId = buildAcpLogicalEventId({
    sessionId: chunk.sessionId,
    turnId: chunk.turnId,
    eventType,
  });
  const identity = {
    ...(chunk.sessionId ? { sessionId: chunk.sessionId } : {}),
    ...(chunk.turnId ? { turnId: chunk.turnId } : {}),
    ...(logicalEventId ? { [ACP_LOGICAL_EVENT_ID_KEY]: logicalEventId } : {}),
  };
  return {
    id: chunk.eventId,
    kind: inferAcpMessageKind(eventType),
    ts: chunk.ts,
    eventType,
    role: 'assistant',
    contentBlocks: [{ type: 'text', text: chunk.text }],
    metadata: {
      ...identity,
      replyEventId: chunk.eventId,
      ...(chunk.fastTurnId ? { fastTurnId: chunk.fastTurnId } : {}),
    },
    payload: { ...identity, text: chunk.text },
    ...(logicalEventId ? { logicalEventId } : {}),
    text: chunk.text,
  };
}

export type FastAgentAssistantTextUpdate = {
  messageId: string;
  partId: string;
  text?: string;
  delta?: string;
  completed?: boolean;
};

type TrackedTextPart = {
  order: number;
  messageId: string;
  text: string;
  completed: boolean;
  consumed: boolean;
};

export function createFastAgentReplyTextTracker() {
  const parts = new Map<string, TrackedTextPart>();
  let nextOrder = 0;

  const ordered = () => [...parts.values()].sort((a, b) => a.order - b.order);
  const unconsumed = () => ordered().filter((part) => !part.consumed);

  return {
    apply(update: FastAgentAssistantTextUpdate): { newPart: boolean } {
      let part = parts.get(update.partId);
      const newPart = part === undefined;
      if (!part) {
        part = {
          order: nextOrder++,
          messageId: update.messageId,
          text: '',
          completed: false,
          consumed: false,
        };
        parts.set(update.partId, part);
      }
      if (update.text !== undefined) {
        part.text = update.text;
      } else if (update.delta) {
        part.text += update.delta;
      }
      if (update.completed) {
        part.completed = true;
      }
      return { newPart };
    },
    sawText(): boolean {
      return parts.size > 0;
    },
    unconsumedText(): string {
      return unconsumed()
        .map((part) => part.text)
        .join('');
    },
    hasIncompleteUnconsumed(): boolean {
      return unconsumed().some((part) => !part.completed);
    },
    consumeUnconsumed(): string {
      const pending = unconsumed();
      for (const part of pending) part.consumed = true;
      return pending.map((part) => part.text).join('');
    },
    consumedText(messageId: string): string {
      return ordered()
        .filter((part) => part.consumed && part.messageId === messageId)
        .map((part) => part.text)
        .join('');
    },
  };
}

export type FastAgentReplyTextTracker = ReturnType<
  typeof createFastAgentReplyTextTracker
>;

export const FAST_AGENT_REPLY_STREAM_INTERVAL_MS = 150;

type PublishFn = (channel: string, payload: string) => Promise<unknown>;

function defaultPublish(): PublishFn | undefined {
  try {
    const redis = getRedis();
    return (channel, payload) => redis.publish(channel, payload);
  } catch (error) {
    console.warn(
      `[Fast Agent] Reply streaming is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

export async function publishFastAgentSessionRefresh(
  conversationId: string,
  event: Omit<FastAgentSessionRefresh, 'publishedAtMs'>,
  publish: PublishFn | undefined = defaultPublish(),
): Promise<void> {
  if (!publish) return;
  try {
    await publish(
      getFastAgentReplyStreamChannel(conversationId),
      JSON.stringify({ ...event, publishedAtMs: Date.now() }),
    );
  } catch (error) {
    console.warn(
      `[Fast Agent] Failed to publish a Session refresh: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function createFastAgentReplyStreamPublisher(options: {
  getConversationId: () => string | null | undefined;
  intervalMs?: number;
  publish?: PublishFn;
}) {
  const intervalMs = options.intervalMs ?? FAST_AGENT_REPLY_STREAM_INTERVAL_MS;
  let publish: PublishFn | undefined | null = options.publish ?? null;
  let pending: FastAgentReplyChunk | undefined;
  let timer: NodeJS.Timeout | undefined;
  let lastSentAtMs = 0;
  let inFlight: Promise<void> = Promise.resolve();

  const send = async (chunk: FastAgentReplyChunk) => {
    const conversationId = options.getConversationId();
    if (!conversationId) return;
    if (publish === null) publish = defaultPublish();
    if (!publish) return;
    try {
      await publish(
        getFastAgentReplyStreamChannel(conversationId),
        JSON.stringify(buildFastAgentReplyChunkEvent(chunk)),
      );
    } catch (error) {
      console.warn(
        `[Fast Agent] Failed to publish a reply chunk: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const flushPending = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    const chunk = pending;
    pending = undefined;
    if (!chunk) return;
    lastSentAtMs = Date.now();
    inFlight = inFlight.then(() => send(chunk));
  };

  return {
    publishChunk(chunk: FastAgentReplyChunk): void {
      if (chunk.text.length === 0) return;
      if (pending && pending.eventId === chunk.eventId) {
        pending = { ...chunk, text: pending.text + chunk.text };
      } else {
        if (pending) flushPending();
        pending = chunk;
      }
      if (timer) return;
      const wait = Math.max(0, lastSentAtMs + intervalMs - Date.now());
      timer = setTimeout(flushPending, wait);
      timer.unref?.();
    },
    async flush(): Promise<void> {
      flushPending();
      await inFlight;
    },
    async dispose(): Promise<void> {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = undefined;
      await inFlight;
    },
  };
}

export type FastAgentReplyStreamPublisher = ReturnType<
  typeof createFastAgentReplyStreamPublisher
>;
