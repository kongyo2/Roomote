import { after } from 'next/server';

import {
  requestFastAgentTurnStop,
  returnFastAgentConversationToStartingModel,
  settleDiscardedFastAgentTurns,
} from '@roomote/cloud-agents/server';
import {
  and,
  db,
  deploymentSettings,
  eq,
  fastAgentParentEvents,
  getSetupModeChoice,
  getSetupTurnsClosedAt,
  gt,
  gte,
  isNull,
  lte,
  or,
  setSetupModeChoice,
  sql,
} from '@roomote/db/server';
import {
  FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE,
  formatErrorForLog,
  isClosedSetupEvent,
  normalizeSetupNewSetupSession,
  resolveSetupProgressMode,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import { completeSetupCommand } from './index';
import {
  findSetupSessionConversationRecord,
  reconcileSetupPlatformEvents,
  SETUP_ALREADY_COMPLETE_MESSAGE,
  SETUP_SESSION_ADVISORY_LOCK,
} from './setup-session';
import { assertAdmin } from './shared';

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

async function readPendingTurns(fastConversationId: string) {
  return db
    .select({
      id: fastAgentParentEvents.id,
      event: fastAgentParentEvents.event,
      createdAt: fastAgentParentEvents.createdAt,
      attempts: fastAgentParentEvents.attempts,
      claimedUntil: fastAgentParentEvents.claimedUntil,
      retryAt: fastAgentParentEvents.retryAt,
      inferenceRetries: fastAgentParentEvents.inferenceRetries,
    })
    .from(fastAgentParentEvents)
    .where(
      and(
        eq(fastAgentParentEvents.conversationId, fastConversationId),
        isNull(fastAgentParentEvents.deliveredAt),
        isNull(fastAgentParentEvents.discardedAt),
      ),
    );
}

/** Discard a pending turn, unless it started or settled since it was read. */
async function discardWaitingTurn(
  id: string,
  reason: string,
  now: Date,
): Promise<boolean> {
  const discarded = await db
    .update(fastAgentParentEvents)
    .set({ discardedAt: now, lastError: reason, updatedAt: now })
    .where(and(eq(fastAgentParentEvents.id, id), waitingTurnWhere(now)))
    .returning({ id: fastAgentParentEvents.id });
  return discarded.length > 0;
}

/**
 * Settle the session after some of its setup turns were discarded: close what
 * a parked turn left open for its resumed run and, if asked to, undo its model
 * switch. Best effort, because the turns are already gone.
 */
async function settleDiscardedSetupTurns(
  fastConversationId: string,
  { returnToStartingModel }: { returnToStartingModel: boolean },
): Promise<void> {
  await settleDiscardedFastAgentTurns(fastConversationId).catch((error) => {
    console.error(
      `[Setup] Failed to settle the session of discarded setup turns: ${formatErrorForLog(error)}`,
    );
  });
  if (!returnToStartingModel) return;
  // A turn that fails on its last fallback returns the session to the model it
  // started with. One that was discarded while it waited never gets there.
  await returnFastAgentConversationToStartingModel(fastConversationId).catch(
    (error) => {
      console.error(
        `[Setup] Failed to return the setup session to its starting model: ${formatErrorForLog(error)}`,
      );
    },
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

  const rows = await readPendingTurns(fastConversationId);
  const now = new Date();
  let discardedCount = 0;
  let discardedRetry = false;
  let runningSince: Date | null = null;
  for (const row of rows) {
    const executing = mayTurnBeExecuting(row, now);
    if (!isClosedSetupEvent(row.event, closedAt)) {
      result.otherWorkMayRun ||= executing;
      continue;
    }
    if (
      !executing &&
      (await discardWaitingTurn(row.id, 'Setup left guided mode.', now))
    ) {
      discardedCount += 1;
      discardedRetry ||= row.inferenceRetries > 0;
      continue;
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
    await settleDiscardedSetupTurns(fastConversationId, {
      // A turn that may be running decides about its model itself.
      returnToStartingModel:
        discardedRetry && !result.setupTurnMayRun && !result.otherWorkMayRun,
    });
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

/**
 * Continue setup without a conversation. The setup session stays linked, so
 * the administrator can return to it.
 */
export async function chooseManualSetupCommand(
  auth: UserAuthSuccess,
): Promise<{ success: true }> {
  assertAdmin(auth);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${SETUP_SESSION_ADVISORY_LOCK}))`,
    );
    // Completion does not always take the lock above, but always writes this
    // row, so the row lock keeps a choice from being stored after it.
    const [settings] = await tx
      .select({
        setupCompletedAt: deploymentSettings.setupCompletedAt,
        setupNewState: deploymentSettings.setupNewState,
      })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'))
      .limit(1)
      .for('update');
    if (settings?.setupCompletedAt) {
      throw new Error(SETUP_ALREADY_COMPLETE_MESSAGE);
    }
    if ((await getSetupModeChoice(tx))?.mode === 'manual') return;
    await setSetupModeChoice(
      {
        mode: 'manual',
        chosenAt: new Date().toISOString(),
        setupSessionId:
          normalizeSetupNewSetupSession(settings?.setupNewState?.setupSession)
            ?.sessionId ?? null,
      },
      tx,
    );
  });
  await endSetupTurns();
  return { success: true };
}

/**
 * Discard the setup turns that wait for a retry or for a process to pick them
 * up, because a new turn is about to take their place. Returns false when a
 * turn of the conversation may be running, which then answers instead.
 */
async function replaceWaitingSetupTurns(
  fastConversationId: string,
): Promise<boolean> {
  const rows = await readPendingTurns(fastConversationId);
  const now = new Date();
  if (rows.some((row) => mayTurnBeExecuting(row, now))) return false;

  let discardedCount = 0;
  let discardedRetry = false;
  let replaced = true;
  for (const { id, event, inferenceRetries } of rows) {
    if (
      event.type !== FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE ||
      event.turnSource !== 'platform_event' ||
      event.platformEventKind !== 'setup'
    ) {
      continue;
    }
    if (
      await discardWaitingTurn(id, 'Replaced when setup was continued.', now)
    ) {
      discardedCount += 1;
      discardedRetry ||= inferenceRetries > 0;
    } else {
      replaced = false;
    }
  }

  if (discardedCount > 0) {
    await settleDiscardedSetupTurns(fastConversationId, {
      returnToStartingModel: discardedRetry && replaced,
    });
  }
  return replaced;
}

/** Ask Roomote for the next step of guided setup, whatever ended the last one. */
export async function continueGuidedSetupCommand(
  auth: UserAuthSuccess,
): Promise<{ status: 'already_running' | 'started' | 'completed' }> {
  assertAdmin(auth);
  const conversation = await findSetupSessionConversationRecord();
  const settings = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, 'default'),
    columns: { setupCompletedAt: true },
  });
  const mode = resolveSetupProgressMode({
    setupCompleted: settings?.setupCompletedAt != null,
    choice: await getSetupModeChoice(),
    hasLiveSetupSession: conversation !== null,
  });
  if (mode === 'completed') throw new Error(SETUP_ALREADY_COMPLETE_MESSAGE);
  if (mode !== 'guided' || !conversation) {
    throw new Error('Guided setup is not in progress.');
  }
  if (conversation.ownerUserId !== auth.userId) {
    throw new Error('Only the setup session owner can continue guided setup.');
  }

  if (!(await replaceWaitingSetupTurns(conversation.fastConversationId))) {
    return { status: 'already_running' };
  }
  const completed = await reconcileSetupPlatformEvents(auth, {
    runKey: new Date().toISOString(),
  });
  return { status: completed ? 'completed' : 'started' };
}
