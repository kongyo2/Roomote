import {
  agentmailConversationParticipants,
  agentmailConversations,
  and,
  authUsers,
  db,
  eq,
  inArray,
  sql,
  users,
} from '@roomote/db/server';

export type AgentMailConversationRow =
  typeof agentmailConversations.$inferSelect;

export type AgentMailReplyRouteData = {
  inboxId: string;
  replyToMessageId: string | null;
  recipientEmail: string | null;
  subject: string | null;
  ownerUserId: string;
  latestOutboundMessageId: string | null;
  outboundIdentityId: string | null;
};

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}

export async function resolveAgentMailSenderUserId(
  senderEmail: string,
): Promise<string | null> {
  const normalized = normalizeEmailAddress(senderEmail);

  const verifiedAuthUser = await db.query.authUsers.findFirst({
    where: and(
      eq(authUsers.email, normalized),
      eq(authUsers.emailVerified, true),
    ),
    columns: { id: true },
  });
  if (!verifiedAuthUser) {
    return null;
  }
  const appUser = await db.query.users.findFirst({
    where: eq(users.id, verifiedAuthUser.id),
    columns: { id: true },
  });
  return appUser?.id ?? null;
}

export async function resolveAgentMailReplyRoute(
  conversationId: string,
): Promise<AgentMailReplyRouteData | null> {
  const conversation = await db.query.agentmailConversations.findFirst({
    where: eq(agentmailConversations.id, conversationId),
    columns: {
      inboxId: true,
      latestInboundMessageId: true,
      latestInboundSenderEmail: true,
      latestOutboundMessageId: true,
      ownerUserId: true,
      outboundIdentityId: true,
      subject: true,
    },
  });

  if (!conversation) {
    return null;
  }

  return {
    inboxId: conversation.inboxId,
    replyToMessageId: conversation.latestInboundMessageId,
    recipientEmail: conversation.latestInboundSenderEmail,
    subject: conversation.subject,
    ownerUserId: conversation.ownerUserId,
    latestOutboundMessageId: conversation.latestOutboundMessageId,
    outboundIdentityId: conversation.outboundIdentityId,
  };
}

export async function advanceAgentMailInboundAnchor(input: {
  conversationId: string;
  messageId: string;
  providerTimestamp: Date;
  senderEmail: string;
  senderUserId: string | null;
}): Promise<boolean> {
  const timestampIso = input.providerTimestamp.toISOString();
  const updated = await db
    .update(agentmailConversations)
    .set({
      latestInboundMessageId: input.messageId,
      latestInboundAt: input.providerTimestamp,
      latestInboundSenderEmail: normalizeEmailAddress(input.senderEmail),
      latestInboundUserId: input.senderUserId,
      version: sql`${agentmailConversations.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agentmailConversations.id, input.conversationId),
        sql`(
          ${agentmailConversations.latestInboundAt} IS NULL
          OR (${agentmailConversations.latestInboundAt}, ${agentmailConversations.latestInboundMessageId})
             < (${timestampIso}::timestamp, ${input.messageId})
        )`,
      ),
    )
    .returning({ id: agentmailConversations.id });

  return updated.length > 0;
}

export async function recordAgentMailOutboundMessage(input: {
  conversationId: string;
  messageId: string;
  providerThreadId?: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const conversation = await tx.query.agentmailConversations.findFirst({
      where: eq(agentmailConversations.id, input.conversationId),
    });
    if (!conversation) return;

    const completesPreparedConversation = Boolean(
      input.providerThreadId &&
      conversation.providerThreadId.startsWith('pending:'),
    );
    const providerThreadId = completesPreparedConversation
      ? input.providerThreadId!
      : conversation.providerThreadId;
    await tx
      .update(agentmailConversations)
      .set({
        providerThreadId,
        latestOutboundMessageId: input.messageId,
        version: sql`${agentmailConversations.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(agentmailConversations.id, input.conversationId));

    if (completesPreparedConversation) {
      await tx
        .insert(agentmailConversationParticipants)
        .values({
          conversationId: conversation.id,
          inboxId: conversation.inboxId,
          providerThreadId,
          userId: conversation.ownerUserId,
          role: 'owner',
          source: 'outbound',
        })
        .onConflictDoNothing();
    }
  });
}

type AgentMailConversationResolution = {
  conversation: AgentMailConversationRow;
  created: boolean;
  joinedAsCc: boolean;
};

export async function resolveOrCreateAgentMailConversation(input: {
  inboxId: string;
  providerThreadId: string;
  senderUserId: string;
  subject: string | null;
  recipientAddresses: string[];
}): Promise<AgentMailConversationResolution> {
  const inboxId = normalizeEmailAddress(input.inboxId);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const senderMembership =
      await db.query.agentmailConversationParticipants.findFirst({
        where: and(
          eq(agentmailConversationParticipants.inboxId, inboxId),
          eq(
            agentmailConversationParticipants.providerThreadId,
            input.providerThreadId,
          ),
          eq(agentmailConversationParticipants.userId, input.senderUserId),
        ),
        columns: { conversationId: true },
      });

    if (senderMembership) {
      const conversation = await db.query.agentmailConversations.findFirst({
        where: eq(agentmailConversations.id, senderMembership.conversationId),
      });
      if (conversation) {
        return { conversation, created: false, joinedAsCc: false };
      }
    }

    const ccCandidate = await findSingleCcJoinCandidate({
      inboxId,
      providerThreadId: input.providerThreadId,
      recipientAddresses: input.recipientAddresses,
    });

    if (ccCandidate) {
      try {
        await db.insert(agentmailConversationParticipants).values({
          conversationId: ccCandidate.id,
          inboxId,
          providerThreadId: input.providerThreadId,
          userId: input.senderUserId,
          role: 'participant',
          source: 'cc',
        });
        return {
          conversation: ccCandidate,
          created: false,
          joinedAsCc: true,
        };
      } catch (error) {
        if (isUniqueViolation(error)) {
          continue;
        }
        throw error;
      }
    }

    try {
      const conversation = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(agentmailConversations)
          .values({
            inboxId,
            providerThreadId: input.providerThreadId,
            ownerUserId: input.senderUserId,
            subject: input.subject,
          })
          .returning();
        if (!created) {
          throw new Error('agentmail conversation insert returned no row');
        }
        await tx.insert(agentmailConversationParticipants).values({
          conversationId: created.id,
          inboxId,
          providerThreadId: input.providerThreadId,
          userId: input.senderUserId,
          role: 'owner',
          source: 'initiator',
        });
        return created;
      });
      return { conversation, created: true, joinedAsCc: false };
    } catch (error) {
      if (isUniqueViolation(error)) {
        continue;
      }
      throw error;
    }
  }

  throw new Error(
    'agentmail conversation resolution did not converge after retry',
  );
}

async function findSingleCcJoinCandidate(input: {
  inboxId: string;
  providerThreadId: string;
  recipientAddresses: string[];
}): Promise<AgentMailConversationRow | null> {
  const addresses = input.recipientAddresses
    .map(normalizeEmailAddress)
    .filter((address) => address && address !== input.inboxId);

  if (addresses.length === 0) {
    return null;
  }

  const recipientUsers = await db.query.authUsers.findMany({
    where: and(
      inArray(authUsers.email, addresses),
      eq(authUsers.emailVerified, true),
    ),
    columns: { id: true },
  });
  const recipientUserIds = new Set(recipientUsers.map((user) => user.id));

  if (recipientUserIds.size === 0) {
    return null;
  }

  const memberships = await db.query.agentmailConversationParticipants.findMany(
    {
      where: and(
        eq(agentmailConversationParticipants.inboxId, input.inboxId),
        eq(
          agentmailConversationParticipants.providerThreadId,
          input.providerThreadId,
        ),
      ),
      columns: { conversationId: true, userId: true },
    },
  );

  const candidateConversationIds = new Set(
    memberships
      .filter((membership) => recipientUserIds.has(membership.userId))
      .map((membership) => membership.conversationId),
  );

  if (candidateConversationIds.size !== 1) {
    return null;
  }

  const [conversationId] = candidateConversationIds;
  const conversation = await db.query.agentmailConversations.findFirst({
    where: eq(agentmailConversations.id, conversationId!),
  });

  return conversation ?? null;
}

export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } }).code;
  const causeCode = (error as { cause?: { code?: string } }).cause?.code;
  return code === '23505' || causeCode === '23505';
}
