import { createHash, randomBytes } from 'node:crypto';

import type { AgentMailMessage } from '@roomote/communication';
import {
  agentmailConversationParticipants,
  agentmailReplyVerificationProofs,
  and,
  authUsers,
  db,
  eq,
  isNull,
  users,
} from '@roomote/db/server';

import { normalizeEmailAddress } from './conversation-store';

export const AGENTMAIL_REPLY_VERIFICATION_TOKEN_PATTERN =
  /rvk_[A-Za-z0-9_-]{32}/g;

const TOKEN_BYTES = 24;
const PROOF_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function hashReplyVerificationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function extractAgentMailReplyVerificationTokens(text: string): string[] {
  return text.match(AGENTMAIL_REPLY_VERIFICATION_TOKEN_PATTERN) ?? [];
}

export async function buildAgentMailReplyVerificationFooter(input: {
  userId: string;
  emailAddress: string;
}): Promise<{ textFooter: string; htmlFooter: string } | null> {
  const emailAddress = normalizeEmailAddress(input.emailAddress);
  const authUser = await db.query.authUsers.findFirst({
    where: and(
      eq(authUsers.id, input.userId),
      eq(authUsers.email, emailAddress),
    ),
    columns: { emailVerified: true },
  });
  if (!authUser || authUser.emailVerified) {
    return null;
  }

  const token = `rvk_${randomBytes(TOKEN_BYTES).toString('base64url')}`;
  await db.insert(agentmailReplyVerificationProofs).values({
    userId: input.userId,
    emailAddress,
    tokenHash: hashReplyVerificationToken(token),
    expiresAt: new Date(Date.now() + PROOF_TTL_MS),
  });

  return {
    textFooter: `\n\nReplying to this email verifies this address on your Roomote account (reference: ${token}).`,
    htmlFooter: `<p style="color:#8a93a3;font-size:12px">Replying to this email verifies this address on your Roomote account (reference: ${token}).</p>`,
  };
}

export async function consumeAgentMailReplyVerification(input: {
  inboxId: string;
  providerThreadId: string;
  senderEmail: string;
  message: AgentMailMessage;
}): Promise<string | null> {
  const senderEmail = normalizeEmailAddress(input.senderEmail);
  const authUser = await db.query.authUsers.findFirst({
    where: and(
      eq(authUsers.email, senderEmail),
      eq(authUsers.emailVerified, false),
    ),
    columns: { id: true },
  });
  if (!authUser) {
    return null;
  }

  const member = await db.query.users.findFirst({
    where: and(eq(users.id, authUser.id), isNull(users.deletedAt)),
    columns: { id: true },
  });
  if (!member) {
    return null;
  }

  const participation =
    await db.query.agentmailConversationParticipants.findFirst({
      where: and(
        eq(
          agentmailConversationParticipants.inboxId,
          normalizeEmailAddress(input.inboxId),
        ),
        eq(
          agentmailConversationParticipants.providerThreadId,
          input.providerThreadId,
        ),
        eq(agentmailConversationParticipants.userId, authUser.id),
      ),
      columns: { id: true },
    });
  if (!participation) {
    return null;
  }

  const searchable = [
    input.message.text,
    input.message.extracted_text,
    input.message.html,
    input.message.extracted_html,
  ]
    .filter((part): part is string => Boolean(part))
    .join('\n');
  const candidates = extractAgentMailReplyVerificationTokens(searchable);

  for (const token of candidates) {
    const proof = await db.query.agentmailReplyVerificationProofs.findFirst({
      where: eq(
        agentmailReplyVerificationProofs.tokenHash,
        hashReplyVerificationToken(token),
      ),
    });
    if (
      !proof ||
      proof.userId !== authUser.id ||
      proof.emailAddress !== senderEmail ||
      proof.consumedAt ||
      proof.expiresAt.getTime() <= Date.now()
    ) {
      continue;
    }

    const verifiedUserId = await db.transaction(async (tx) => {
      const memberRows = await tx
        .select({ id: users.id, deletedAt: users.deletedAt })
        .from(users)
        .where(eq(users.id, authUser.id))
        .for('update');
      const member = memberRows[0];
      if (!member || member.deletedAt) {
        return null;
      }
      const participantRows = await tx
        .select({ id: agentmailConversationParticipants.id })
        .from(agentmailConversationParticipants)
        .where(
          and(
            eq(
              agentmailConversationParticipants.inboxId,
              normalizeEmailAddress(input.inboxId),
            ),
            eq(
              agentmailConversationParticipants.providerThreadId,
              input.providerThreadId,
            ),
            eq(agentmailConversationParticipants.userId, authUser.id),
          ),
        )
        .for('update');
      if (participantRows.length === 0) {
        return null;
      }
      const updated = await tx
        .update(authUsers)
        .set({ emailVerified: true, updatedAt: new Date() })
        .where(
          and(
            eq(authUsers.id, authUser.id),
            eq(authUsers.email, senderEmail),
            eq(authUsers.emailVerified, false),
          ),
        )
        .returning({ id: authUsers.id });
      if (updated.length === 0) {
        return null;
      }
      await tx
        .update(agentmailReplyVerificationProofs)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(agentmailReplyVerificationProofs.id, proof.id),
            isNull(agentmailReplyVerificationProofs.consumedAt),
          ),
        );
      return authUser.id;
    });
    if (verifiedUserId) {
      return verifiedUserId;
    }

    const current = await db.query.authUsers.findFirst({
      where: and(
        eq(authUsers.id, authUser.id),
        eq(authUsers.email, senderEmail),
        eq(authUsers.emailVerified, true),
      ),
      columns: { id: true },
    });
    if (current) {
      return current.id;
    }
  }

  return null;
}
