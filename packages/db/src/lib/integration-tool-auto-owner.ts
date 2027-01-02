import { and, eq, isNull, sql } from 'drizzle-orm';

import { ACP_ENVELOPE_EVENT_TYPES } from '@roomote/types';

import { db } from '../db';
import { fastAgentMessages, taskMessages, users } from '../schema';

type PromptSenders =
  | { kind: 'none' }
  | { kind: 'one'; userId: string }
  | { kind: 'several' };

export async function findSessionPromptSenders(
  conversationId: string,
): Promise<PromptSenders> {
  const rows = await db
    .selectDistinct({
      userId: sql<string | null>`${fastAgentMessages.metadata}->>'userId'`,
      externalId: sql<string>`coalesce(${fastAgentMessages.metadata}->>'senderExternalId', '')`,
    })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, conversationId),
        eq(fastAgentMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.UserPrompt),
        eq(fastAgentMessages.role, 'user'),
        sql`${fastAgentMessages.metadata}->>'turnSource' = 'human'`,
      ),
    )
    .limit(2);
  const [only, another] = rows;
  if (!only) return { kind: 'none' };
  return another || !only.userId
    ? { kind: 'several' }
    : { kind: 'one', userId: only.userId };
}

export async function findTaskPromptSenders(
  taskId: string,
): Promise<PromptSenders> {
  const rows = await db
    .selectDistinct({
      userId: sql<string>`${taskMessages.metadata}->>'userId'`,
      externalId: sql<string>`coalesce(${taskMessages.metadata}->>'senderExternalId', '')`,
    })
    .from(taskMessages)
    .where(
      and(
        eq(taskMessages.taskId, taskId),
        eq(taskMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.UserPrompt),
        sql`${taskMessages.metadata}->>'userId' is not null`,
      ),
    )
    .limit(2);
  const [only, another] = rows;
  if (!only) return { kind: 'none' };
  return another ? { kind: 'several' } : { kind: 'one', userId: only.userId };
}

export async function getIntegrationToolAutoOwner(
  userId: string,
): Promise<{ name?: string; email?: string } | undefined> {
  const [user] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (!user) return undefined;
  const name = user.name.trim();
  const email = user.email.trim();
  if (!name && !email) return undefined;
  return { ...(name ? { name } : {}), ...(email ? { email } : {}) };
}

export async function resolveSessionIntegrationToolAutoOwner(input: {
  conversationId: string;
  ownerUserId: string;
}): Promise<{ name?: string; email?: string } | undefined> {
  const senders = await findSessionPromptSenders(input.conversationId);
  if (senders.kind !== 'one' || senders.userId !== input.ownerUserId) {
    return undefined;
  }
  return getIntegrationToolAutoOwner(input.ownerUserId);
}
