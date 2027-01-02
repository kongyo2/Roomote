import { eq, sql } from 'drizzle-orm';
import { FAST_AGENT_MEMORY_MAX_CHARS } from '@roomote/types';

import { type DatabaseOrTransaction } from '../db';
import { fastAgentConversations, fastAgentMemoryEvents } from '../schema';
import { runInTransactionIfAvailable } from './transaction-utils';
import { createMemoryOutboxLifecycle } from './memory-outbox-lifecycle';

export type FastAgentMemoryEventRow = typeof fastAgentMemoryEvents.$inferSelect;

const fastAgentMemoryOutboxLifecycle =
  createMemoryOutboxLifecycle<FastAgentMemoryEventRow>(fastAgentMemoryEvents);

const PROCESSING_RECLAIM_INTERVAL = '15 minutes';

export type AppendFastAgentMemoryResult =
  | { saved: true }
  | { saved: false; reason: 'memory_full' | 'private_conversation' };

export async function isFastConversationSharedBrainEligible(
  database: DatabaseOrTransaction,
  conversationId: string,
): Promise<boolean> {
  const [conversation] = await database
    .select({ privacy: fastAgentConversations.privacy })
    .from(fastAgentConversations)
    .where(eq(fastAgentConversations.id, conversationId))
    .limit(1);
  return conversation?.privacy === 'shared';
}

export async function getFastAgentConversationMemory(
  database: DatabaseOrTransaction,
  conversationId: string,
): Promise<string | null> {
  const [row] = await database
    .select({ memory: fastAgentMemoryEvents.memory })
    .from(fastAgentMemoryEvents)
    .where(eq(fastAgentMemoryEvents.conversationId, conversationId))
    .limit(1);
  return row?.memory ?? null;
}

export async function appendFastAgentMemory(
  database: DatabaseOrTransaction,
  conversationId: string,
  fact: string,
): Promise<AppendFastAgentMemoryResult> {
  const line = `- ${fact.trim()}`;

  return runInTransactionIfAvailable(database, async (tx) => {
    if (!(await isFastConversationSharedBrainEligible(tx, conversationId))) {
      return { saved: false, reason: 'private_conversation' };
    }
    const [existing] = await tx
      .select({ memory: fastAgentMemoryEvents.memory })
      .from(fastAgentMemoryEvents)
      .where(eq(fastAgentMemoryEvents.conversationId, conversationId))
      .for('update');

    if (
      existing &&
      existing.memory.length + line.length + 1 > FAST_AGENT_MEMORY_MAX_CHARS
    ) {
      return { saved: false, reason: 'memory_full' };
    }

    await tx
      .insert(fastAgentMemoryEvents)
      .values({ conversationId, memory: line })
      .onConflictDoUpdate({
        target: fastAgentMemoryEvents.conversationId,
        set: {
          memory: sql`${fastAgentMemoryEvents.memory} || E'\n' || ${line}`,
          revision: sql`${fastAgentMemoryEvents.revision} + 1`,
          status: sql`case when ${fastAgentMemoryEvents.status} = 'processing' then 'processing' else 'pending' end`,
          attempts: sql`case when ${fastAgentMemoryEvents.status} = 'processing' then ${fastAgentMemoryEvents.attempts} else 0 end`,
          lastError: null,
          updatedAt: sql`now()`,
        },
      });

    return { saved: true };
  });
}

export async function claimPendingFastAgentMemoryEvents(
  database: DatabaseOrTransaction,
  limit: number,
): Promise<FastAgentMemoryEventRow[]> {
  return fastAgentMemoryOutboxLifecycle.claim(
    database,
    sql`
        SELECT event.id
        FROM ${fastAgentMemoryEvents} AS event
        WHERE event.status = 'pending'
           OR (
             event.status = 'processing'
             AND event.updated_at < now() - ${sql.raw(`interval '${PROCESSING_RECLAIM_INTERVAL}'`)}
           )
        ORDER BY event.updated_at DESC, event.id DESC
        LIMIT ${limit}
        FOR UPDATE OF event SKIP LOCKED
    `,
  );
}

export async function releaseFastAgentMemoryEvents(
  database: DatabaseOrTransaction,
  ids: string[],
): Promise<void> {
  await fastAgentMemoryOutboxLifecycle.release(database, ids);
}

export async function markFastAgentMemoryEvent(
  database: DatabaseOrTransaction,
  id: string,
  status: 'pending' | 'skipped',
  lastError?: string,
): Promise<void> {
  await fastAgentMemoryOutboxLifecycle.mark(database, id, status, lastError);
}

export async function settleFastAgentMemoryEvent(
  database: DatabaseOrTransaction,
  id: string,
  claimedRevision: number,
  outcome: 'done' | 'failed',
  lastError?: string,
): Promise<'settled' | 'superseded'> {
  return fastAgentMemoryOutboxLifecycle.settle(
    database,
    id,
    claimedRevision,
    outcome,
    lastError,
  );
}
