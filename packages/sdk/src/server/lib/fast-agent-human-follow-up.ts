import {
  acquireFastAgentTurnLock,
  FAST_AGENT_DURABLE_TURN_CLAIM_MS,
  type FastAgentTurnLockHandle,
} from '@roomote/cloud-agents/server';
import {
  and,
  db,
  eq,
  fastAgentParentEvents,
  isNull,
  ne,
} from '@roomote/db/server';
import type {
  FastAgentHumanFollowUpEvent,
  FastAgentParent,
} from '@roomote/types';

import {
  enqueueFastAgentParentEvent,
  normalizeFastAgentParentEvent,
} from './fast-agent-parent-event-queue';

export type FastAgentDurableTurn = {
  id: string;
  eventKey: string;
  resumed?: boolean;
};

export type FastAgentInlineHumanTurnAdmission =
  | { status: 'admitted'; turn: FastAgentDurableTurn }
  | { status: 'settled' };

export type FastAgentHumanFollowUpAdmission =
  | {
      kind: 'turn';
      turnLock: FastAgentTurnLockHandle;
      durable: FastAgentDurableTurn | null;
      settled?: boolean;
    }
  | { kind: 'queued'; abort: () => Promise<void> }
  | { kind: 'steered'; abort: () => Promise<void> };

function supersedesPendingTurns(event: FastAgentHumanFollowUpEvent): boolean {
  return !event.input && event.turnSource !== 'platform_event';
}

export async function persistFastAgentInlineHumanTurn(params: {
  parent: FastAgentParent;
  event: FastAgentHumanFollowUpEvent;
}): Promise<FastAgentDurableTurn | null> {
  const admission = await admitFastAgentInlineHumanTurn(params);
  return admission.status === 'admitted' ? admission.turn : null;
}

export async function admitFastAgentInlineHumanTurn(params: {
  parent: FastAgentParent;
  event: FastAgentHumanFollowUpEvent;
}): Promise<FastAgentInlineHumanTurnAdmission> {
  const normalized = normalizeFastAgentParentEvent(params);
  if (normalized.event.type !== 'human_follow_up') {
    throw new Error('Fast inline admission received a non-human event.');
  }
  const { parent, event, eventKey } = normalized;
  return db.transaction(async (tx) => {
    const claimedUntil = new Date(
      Date.now() + FAST_AGENT_DURABLE_TURN_CLAIM_MS,
    );
    const inserted = await tx
      .insert(fastAgentParentEvents)
      .values({
        conversationId: parent.sessionId,
        eventKey,
        parent,
        event,
        admission: 'inline',
        claimedUntil,
      })
      .onConflictDoNothing({ target: fastAgentParentEvents.eventKey })
      .returning({ id: fastAgentParentEvents.id });

    const row = await tx.query.fastAgentParentEvents.findFirst({
      where: eq(fastAgentParentEvents.eventKey, eventKey),
      columns: {
        id: true,
        admission: true,
        deliveredAt: true,
        discardedAt: true,
      },
    });
    if (!row) {
      throw new Error(
        `Fast inline turn admission row ${eventKey} vanished mid-transaction.`,
      );
    }
    if (row.deliveredAt || row.discardedAt) {
      return { status: 'settled' as const };
    }
    const resumed = inserted.length === 0 && row.admission === 'inline';
    if (resumed) {
      await tx
        .update(fastAgentParentEvents)
        .set({ claimedUntil, updatedAt: new Date() })
        .where(eq(fastAgentParentEvents.id, row.id));
    }

    if (
      supersedesPendingTurns(event) &&
      event.allowSilentAmbientReply !== true
    ) {
      await tx
        .update(fastAgentParentEvents)
        .set({
          discardedAt: new Date(),
          lastError: 'Superseded by a newer human message.',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fastAgentParentEvents.conversationId, parent.sessionId),
            eq(fastAgentParentEvents.admission, 'inline'),
            ne(fastAgentParentEvents.eventKey, eventKey),
            isNull(fastAgentParentEvents.deliveredAt),
            isNull(fastAgentParentEvents.discardedAt),
          ),
        );
    }

    return {
      status: 'admitted' as const,
      turn: { id: row.id, eventKey, ...(resumed ? { resumed: true } : {}) },
    };
  });
}

export async function admitFastAgentHumanFollowUp(params: {
  parent: FastAgentParent;
  event: FastAgentHumanFollowUpEvent;
  forceQueue?: boolean;
}): Promise<FastAgentHumanFollowUpAdmission> {
  const turnLock = params.forceQueue
    ? null
    : await acquireFastAgentTurnLock({
        conversation: params.parent.conversation,
        maxWaitMs: 0,
      });
  if (turnLock) {
    const admission = await admitFastAgentInlineHumanTurn(params).catch(
      (error) => {
        console.error(
          `[Fast Agent] Failed to persist inline turn admission: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      },
    );
    if (admission?.status === 'settled') {
      return { kind: 'turn', turnLock, durable: null, settled: true };
    }
    return { kind: 'turn', turnLock, durable: admission?.turn ?? null };
  }

  const { eventKey } = await enqueueFastAgentParentEvent({
    parent: params.parent,
    event: params.event,
  });
  return {
    kind: params.forceQueue ? 'queued' : 'steered',
    abort: async () => {
      await db
        .update(fastAgentParentEvents)
        .set({
          discardedAt: new Date(),
          lastError: 'Fast human follow-up admission was withdrawn.',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fastAgentParentEvents.eventKey, eventKey),
            isNull(fastAgentParentEvents.deliveredAt),
            isNull(fastAgentParentEvents.discardedAt),
          ),
        );
    },
  };
}
