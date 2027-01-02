import {
  resolveTeamsBotRuntimeCredentials,
  resolveTeamsInvocationBotName,
} from '@roomote/db/server';
import { findTeamsPrimaryConversation } from '@roomote/sdk/server';

import type { UserAuthSuccess } from '@/types';
import { Env } from '@/lib/server';
import { resolveAuthProviderConfig } from '@/lib/server/auth-provider-config';

import {
  checkTeamsBotCredentials,
  type TeamsBotCredentialCheck,
} from './bot-credential-check';

type TeamsIntegrationStatus = {
  botConfigured: boolean;
  botCredentialCheck: TeamsBotCredentialCheck;
  botUsesTenantSpecificTokenFlow: boolean;
  botUsesMicrosoftAuthFallback: boolean;
  microsoftAuthConfigured: boolean;
  webhookUrl: string;
  openInTeamsUrl: string | null;
  botName: string;
  primaryConversationReady: boolean;
  primaryConversationType: string | null;
};

function getTeamsWebhookUrl() {
  return new URL(
    '/api/webhooks/teams',
    Env.R_PUBLIC_URL ?? Env.R_APP_URL,
  ).toString();
}

function getOpenInTeamsUrl(botAppId: string | null) {
  if (!botAppId) {
    return null;
  }

  return `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(`28:${botAppId}`)}`;
}

export async function getTeamsIntegrationStatusCommand(
  auth: UserAuthSuccess,
): Promise<TeamsIntegrationStatus> {
  void auth;

  const credentials = await resolveTeamsBotRuntimeCredentials();
  const [authProviderConfig, primaryConversation, botName, botCredentialCheck] =
    await Promise.all([
      resolveAuthProviderConfig(),
      findTeamsPrimaryConversation(),
      resolveTeamsInvocationBotName(),
      checkTeamsBotCredentials(credentials),
    ]);

  return {
    botConfigured: Boolean(credentials.botAppId && credentials.botAppPassword),
    botCredentialCheck,
    botUsesTenantSpecificTokenFlow: Boolean(credentials.botTenantId),
    botUsesMicrosoftAuthFallback: false,
    microsoftAuthConfigured: Boolean(
      authProviderConfig.microsoftClientId &&
      authProviderConfig.microsoftClientSecret &&
      authProviderConfig.microsoftTenantId,
    ),
    webhookUrl: getTeamsWebhookUrl(),
    openInTeamsUrl: getOpenInTeamsUrl(credentials.botAppId),
    botName,
    primaryConversationReady: primaryConversation !== null,
    primaryConversationType: primaryConversation?.conversationType ?? null,
  };
}
