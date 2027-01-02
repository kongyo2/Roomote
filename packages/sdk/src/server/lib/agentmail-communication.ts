import { AgentMailCommunicationProvider } from '@roomote/communication/agentmail-provider';
import {
  isAgentMailOutboundEnabled,
  resolveAgentMailRuntimeCredentials,
} from '@roomote/db/server';

import {
  recordAgentMailOutboundMessage,
  resolveAgentMailReplyRoute,
} from './agentmail/conversation-store';
import {
  AgentMailRecipientUnavailableError,
  resolveAgentMailOutboundRecipient,
} from './agentmail/outbound';
import { buildAgentMailReplyVerificationFooter } from './agentmail/reply-verification';
import { buildAgentMailUnsubscribeUrl } from './agentmail/unsubscribe-tokens';

type AgentMailCommunicationProviderRuntimeOptions = {
  fetch?: typeof fetch;
};

export async function createAgentMailCommunicationProviderFromRuntimeCredentials(
  options?: AgentMailCommunicationProviderRuntimeOptions,
): Promise<AgentMailCommunicationProvider | null> {
  if (!(await isAgentMailOutboundEnabled())) {
    return null;
  }

  const { apiKey } = await resolveAgentMailRuntimeCredentials();

  if (!apiKey) {
    return null;
  }

  return new AgentMailCommunicationProvider({
    apiKey,
    resolveRoute: async (conversationId) => {
      const route = await resolveAgentMailReplyRoute(conversationId);
      if (!route || route.replyToMessageId) {
        return route;
      }
      const recipient = await resolveAgentMailOutboundRecipient(
        route.ownerUserId,
        route.outboundIdentityId,
      );
      if (!recipient.ok) {
        throw new AgentMailRecipientUnavailableError(
          conversationId,
          recipient.reason,
        );
      }
      const unsubscribeUrl = buildAgentMailUnsubscribeUrl(
        recipient.emailAddress,
      );
      const replyVerification = route.latestOutboundMessageId
        ? null
        : await buildAgentMailReplyVerificationFooter({
            userId: route.ownerUserId,
            emailAddress: recipient.emailAddress,
          });
      return {
        ...route,
        replyToMessageId: route.latestOutboundMessageId,
        recipientEmail: recipient.emailAddress,
        ...(!route.latestOutboundMessageId
          ? {
              outboundStart: {
                textFooter: `\n\nTo stop receiving these emails: ${unsubscribeUrl}${replyVerification?.textFooter ?? ''}`,
                htmlFooter: `<p style="color:#8a93a3;font-size:12px;margin-top:24px"><a href="${unsubscribeUrl}" style="color:#8a93a3">Stop receiving these emails</a></p>${replyVerification?.htmlFooter ?? ''}`,
                headers: {
                  'List-Unsubscribe': `<${unsubscribeUrl}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
              },
            }
          : {}),
      };
    },
    onMessageSent: async ({ conversationId, messageId, threadId }) => {
      await recordAgentMailOutboundMessage({
        conversationId,
        messageId,
        ...(threadId ? { providerThreadId: threadId } : {}),
      });
    },
    ...(options?.fetch ? { fetch: options.fetch } : {}),
  });
}
