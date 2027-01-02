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

export function mayTurnBeExecuting(row: PendingTurnRow, now: Date): boolean {
  if (row.claimedUntil && row.claimedUntil > now) return true;
  return row.attempts > 0 && (!row.retryAt || row.retryAt <= now);
}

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
  await returnFastAgentConversationToStartingModel(fastConversationId).catch(
    (error) => {
      console.error(
        `[Setup] Failed to return the setup session to its starting model: ${formatErrorForLog(error)}`,
      );
    },
  );
}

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
        isNull(fastAgentParentEvents.admission),
        sql`${fastAgentParentEvents.event} ->> 'type' = ${FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE}`,
      ),
    );
  return replies.some(({ event }) => !isClosedSetupEvent(event, closedAt));
}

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
    result.setupTurnMayRun = true;
    if (!runningSince || row.createdAt < runningSince) {
      runningSince = row.createdAt;
    }
  }

  if (runningSince && !result.otherWorkMayRun) {
    result.otherWorkMayRun = await mayHaveTakenInReply(
      fastConversationId,
      runningSince,
      closedAt,
    );
  }

  if (discardedCount > 0) {
    await settleDiscardedSetupTurns(fastConversationId, {
      returnToStartingModel:
        discardedRetry && !result.setupTurnMayRun && !result.otherWorkMayRun,
    });
  }
  return result;
}

async function endSetupTurns(): Promise<void> {
  try {
    const conversation = await findSetupSessionConversationRecord();
    if (!conversation) return;
    const { fastConversationId } = conversation;

    const { setupTurnMayRun } =
      await discardWaitingSetupTurns(fastConversationId);
    if (!setupTurnMayRun) return;

    after(async () => {
      try {
        const current = await discardWaitingSetupTurns(fastConversationId);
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

export async function chooseManualSetupCommand(
  auth: UserAuthSuccess,
): Promise<{ success: true }> {
  assertAdmin(auth);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${SETUP_SESSION_ADVISORY_LOCK}))`,
    );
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
