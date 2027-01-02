import type {
  AcpMessage,
  AcpPersistedEnvelope,
  AcpTurnCompletedEvent,
  TaskEvent,
} from '@roomote/types';
import { ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL } from '@roomote/types';

interface RuntimeEnvelopeBus {
  taskEvent: (event: TaskEvent) => void;
  runtimeOutput: (event: AcpMessage) => void;
  runtimePersistedEnvelope: (envelope: AcpPersistedEnvelope) => void;
  runtimeTurnCompleted: (event: AcpTurnCompletedEvent) => void;
}

export type PersistableEnvelope = Omit<AcpPersistedEnvelope, 'protocol'> & {
  visibleInTranscript?: boolean;
};

export class RuntimeEnvelopeBuilder {
  private lastMessageTs = 0;

  constructor(private readonly bus: RuntimeEnvelopeBus) {}

  nextTs(): number {
    const now = Date.now();
    const next = Math.max(now, this.lastMessageTs + 1);
    this.lastMessageTs = next;
    return next;
  }

  emitOutput(event: AcpMessage): void {
    this.bus.runtimeOutput(event);
  }

  emitPersisted(envelope: PersistableEnvelope): void {
    this.bus.runtimePersistedEnvelope({
      ...envelope,
      contentBlocks: envelope.contentBlocks ?? [],
      metadata: envelope.metadata ?? null,
      protocol: ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
    } satisfies AcpPersistedEnvelope);
  }

  emitTurnCompleted(event: Omit<AcpTurnCompletedEvent, 'protocol'>): void {
    this.bus.runtimeTurnCompleted({
      protocol: ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
      ...event,
    } satisfies AcpTurnCompletedEvent);
  }

  emitTaskEvent(event: TaskEvent): void {
    this.bus.taskEvent(event);
  }
}
