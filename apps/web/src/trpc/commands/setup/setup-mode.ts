import { after } from 'next/server';

import {
  reconcileFastAgentInferenceRetryNotices,
  requestFastAgentTurnStop,
} from '@roomote/cloud-agents/server';
import {
  and,
  db,
  eq,
  fastAgentParentEvents,
  getSetupTurnsClosedAt,
  gt,
  gte,
  isNull,
  lte,
  or,
  sql,
} from '@roomote/db/server';
import {
  FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE,
  formatErrorForLog,
  isClosedSetupEvent,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import { completeSetupCommand } from './index';
import { findSetupSessionConversationRecord } from './setup-session';

type PendingTurnRow = {
  attempts: number;
  claimedUntil: Date | null;
  retryAt: Date | null;
};

/**
 * Whether a pending turn may be running in some process right now. A claim
 * alone does not tell: turns the queue worker delivers never hold one, and a
 * turn it resumes has none until its first renewal. Those only count an
 * attempt and keep no future retry time.
 */
export function mayTurnBeExecuting(row: PendingTurnRow, now: Date): boolean {
  if (row.claimedUntil && row.claimedUntil > now) return true;
  return row.attempts > 0 && (!row.retryAt || row.retryAt <= now);
}

/** The pending turns {@link mayTurnBeExecuting} rejects, as a condition. */
function waitingTurnWhere(now: Date) {
  return and(
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    or(
      isNull(fastAgentParentEvents.claimedUntil),
      lte(fastAgentParentEvents.claimedUntil, now),
    ),
    or(
      eq(fastAgentParentEvents.attempts, 0),
      gt(fastAgentParentEvents.retryAt, now),
    ),
  );
}

/**
 * Whether a turn that has been pending since `since` may be answering a reply
 * that is not setup's own. A running turn takes queued replies in and marks
 * their rows delivered at once, so such a reply is lost if that turn stops.
 * Nothing records which turn took a reply in: one that had a turn of its own
 * since then counts too, which only means that the setup turn is not stopped.
 */
async function mayHaveTakenInReply(
  fastConversationId: string,
  since: Date,
  closedAt: string,
): Promise<boolean> {
  const replies = await db
    .select({ event: fastAgentParentEvents.event })
    .from(fastAgentParentEvents)
    .where(
      and(
        eq(fastAgentParentEvents.conversationId, fastConversationId),
        gte(fastAgentParentEvents.deliveredAt, since),
        // Inline-admitted rows always are turns of their own.
        isNull(fastAgentParentEvents.admission),
        sql`${fastAgentParentEvents.event} ->> 'type' = ${FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE}`,
      ),
    );
  return replies.some(({ event }) => !isClosedSetupEvent(event, closedAt));
}

/**
 * Discard the setup turns that are waiting although setup was left, and
 * report what may still be running in the conversation.
 */
async function discardWaitingSetupTurns(
  fastConversationId: string,
): Promise<{ setupTurnMayRun: boolean; otherWorkMayRun: boolean }> {
  const result = { setupTurnMayRun: false, otherWorkMayRun: false };
  const closedAt = await getSetupTurnsClosedAt(fastConversationId);
  if (!closedAt) return result;

  const rows = await db
    .select({
      id: fastAgentParentEvents.id,
      event: fastAgentParentEvents.event,
      createdAt: fastAgentParentEvents.createdAt,
      attempts: fastAgentParentEvents.attempts,
      claimedUntil: fastAgentParentEvents.claimedUntil,
      retryAt: fastAgentParentEvents.retryAt,
    })
    .from(fastAgentParentEvents)
    .where(
      and(
        eq(fastAgentParentEvents.conversationId, fastConversationId),
        isNull(fastAgentParentEvents.deliveredAt),
        isNull(fastAgentParentEvents.discardedAt),
      ),
    );

  const now = new Date();
  let discardedCount = 0;
  let runningSince: Date | null = null;
  for (const row of rows) {
    const executing = mayTurnBeExecuting(row, now);
    if (!isClosedSetupEvent(row.event, closedAt)) {
      result.otherWorkMayRun ||= executing;
      continue;
    }
    if (!executing) {
      const [discarded] = await db
        .update(fastAgentParentEvents)
        .set({
          discardedAt: now,
          lastError: 'Setup left guided mode.',
          updatedAt: now,
        })
        .where(and(eq(fastAgentParentEvents.id, row.id), waitingTurnWhere(now)))
        .returning({ id: fastAgentParentEvents.id });
      if (discarded) {
        discardedCount += 1;
        continue;
      }
    }
    // Running, or it started or settled since the rows were read.
    result.setupTurnMayRun = true;
    if (!runningSince || row.createdAt < runningSince) {
      runningSince = row.createdAt;
    }
  }

  // Read after the pending rows, so that a reply taken in meanwhile is seen.
  if (runningSince && !result.otherWorkMayRun) {
    result.otherWorkMayRun = await mayHaveTakenInReply(
      fastConversationId,
      runningSince,
      closedAt,
    );
  }

  if (discardedCount > 0) {
    // The transcript may still announce a retry of a turn that is now gone.
    await reconcileFastAgentInferenceRetryNotices(
      fastConversationId,
      'turn_settled_reconcile',
    );
  }
  return result;
}

/**
 * End the setup turns that are still outstanding once the administrator left
 * guided setup. Call it only after that choice is committed: a turn that
 * starts later sees the choice and ends itself. Best effort, because those
 * same checks also retire whatever this misses.
 */
async function endSetupTurns(): Promise<void> {
  try {
    const conversation = await findSetupSessionConversationRecord();
    if (!conversation) return;
    const { fastConversationId } = conversation;

    const { setupTurnMayRun } =
      await discardWaitingSetupTurns(fastConversationId);
    if (!setupTurnMayRun) return;

    // Stopping waits for the running turn to settle, so it must not hold up
    // the response.
    after(async () => {
      try {
        const current = await discardWaitingSetupTurns(fastConversationId);
        // A stop ends whichever turn holds the conversation, so it is only
        // safe while that turn can only be working for setup.
        if (!current.setupTurnMayRun || current.otherWorkMayRun) return;
        await requestFastAgentTurnStop({
          surface: conversation.surface,
          workspaceId: conversation.workspaceId,
          conversationId: conversation.conversationId,
        });
      } catch (error) {
        console.error(
          `[Setup] Failed to stop the running setup turn: ${formatErrorForLog(error)}`,
        );
      }
    });
  } catch (error) {
    console.error(
      `[Setup] Failed to end outstanding setup turns: ${formatErrorForLog(error)}`,
    );
  }
}

/** Complete setup with whatever is configured and end its outstanding turns. */
export async function finishSetupCommand(
  auth: UserAuthSuccess,
  input?: { productUpdatesEnabled?: boolean },
) {
  const result = await completeSetupCommand(auth, input, {
    requireIncomplete: true,
    finishEarly: true,
  });
  if (result.completionState === 'completed') {
    await endSetupTurns();
  }
  return result;
}
