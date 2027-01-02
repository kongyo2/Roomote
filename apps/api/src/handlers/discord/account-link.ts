import { buildAccountLinkThreadReplyText } from '@roomote/communication/chat-messages';
import type { DiscordInteraction } from '@roomote/communication/discord-event';
import {
  DiscordApiError,
  type DiscordCommunicationProvider,
} from '@roomote/communication/discord-provider';
import { Env } from '@roomote/env';
import { getRedis } from '@roomote/redis';

import { apiLogger } from '../../logging.js';
import { appendAccountLinkHelpText } from '../account-link-help.js';
import { replyToDiscordEvent } from './replies.js';
import type { DiscordChannelContext } from './task-launch.js';

const DISCORD_ACCOUNT_LABEL = 'Discord account';
const DISCORD_LINKED_ACCOUNTS_LABEL = 'Settings → Personal → Linked Accounts';
const DISCORD_LINK_CODE_INSTRUCTION = 'DM me with `/link code:<code>`';

function getPersonalLinkedAccountsSettingsUrl(): string | null {
  try {
    return new URL('/settings/personal', Env.R_APP_URL).toString();
  } catch {
    return null;
  }
}

function formatDiscordLinkedAccountsPath(): string {
  const settingsUrl = getPersonalLinkedAccountsSettingsUrl();
  return settingsUrl
    ? `[${DISCORD_LINKED_ACCOUNTS_LABEL}](${settingsUrl})`
    : `**${DISCORD_LINKED_ACCOUNTS_LABEL}**`;
}

export function buildDiscordAccountLinkFallbackInstruction(): string {
  return `Generate a code under ${formatDiscordLinkedAccountsPath()}, then ${DISCORD_LINK_CODE_INSTRUCTION}.`;
}

export async function buildDiscordLinkRequiredMessage(): Promise<string> {
  return appendAccountLinkHelpText(
    `Link your Discord account to Roomote before starting tasks. ${buildDiscordAccountLinkFallbackInstruction()}`,
  );
}

export async function buildDiscordChannelAutoStartLinkMessage(
  channelName: string,
): Promise<string> {
  return appendAccountLinkHelpText(
    [
      `Roomote watches **#${channelName}** and starts a task for each new message, but your Discord account is not linked to a Roomote account yet, so your message did not start one.`,
      `Generate a code under ${formatDiscordLinkedAccountsPath()} in Roomote, then reply here with \`/link code:<code>\`.`,
    ].join('\n\n'),
  );
}

const ACCOUNT_LINK_DM_DEDUPE_PREFIX = 'discord:account-link-dm:';
const ACCOUNT_LINK_DM_DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const ACCOUNT_LINK_DM_SLOT_PENDING = 'pending';
const ACCOUNT_LINK_DM_PENDING_TTL_SECONDS = 120;
const ACCOUNT_LINK_DM_SLOT_SENT = 'sent';
const ACCOUNT_LINK_DM_SLOT_LEGACY = '1';

const ACCOUNT_LINK_DM_IN_FLIGHT_WAIT_MS = 2_500;
const ACCOUNT_LINK_DM_IN_FLIGHT_POLL_MS = 50;

export const accountLinkDmInFlightWait = {
  timeoutMs: ACCOUNT_LINK_DM_IN_FLIGHT_WAIT_MS,
  intervalMs: ACCOUNT_LINK_DM_IN_FLIGHT_POLL_MS,
  sleep: (milliseconds: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

type AccountLinkDmSlotResult =
  | 'claimed'
  | 'sent_recently'
  | 'in_flight'
  | 'unavailable';

export function isDiscordDmBlockedError(error: unknown): boolean {
  return (
    error instanceof DiscordApiError &&
    (error.code === 50007 || error.code === '50007')
  );
}

function accountLinkDmSlotKey(discordUserId: string): string {
  return `${ACCOUNT_LINK_DM_DEDUPE_PREFIX}${discordUserId}`;
}

function classifyAccountLinkDmSlotValue(
  value: string | null,
): Exclude<AccountLinkDmSlotResult, 'claimed' | 'unavailable'> | null {
  if (
    value === ACCOUNT_LINK_DM_SLOT_SENT ||
    value === ACCOUNT_LINK_DM_SLOT_LEGACY
  ) {
    return 'sent_recently';
  }
  if (value === ACCOUNT_LINK_DM_SLOT_PENDING) {
    return 'in_flight';
  }
  return null;
}

export async function claimAccountLinkDmSlot(
  discordUserId: string,
): Promise<AccountLinkDmSlotResult> {
  const key = accountLinkDmSlotKey(discordUserId);
  try {
    const acquired = await getRedis().set(
      key,
      ACCOUNT_LINK_DM_SLOT_PENDING,
      'EX',
      ACCOUNT_LINK_DM_PENDING_TTL_SECONDS,
      'NX',
    );
    if (acquired === 'OK') {
      return 'claimed';
    }
    const value = await getRedis().get(key);
    return classifyAccountLinkDmSlotValue(value) ?? 'unavailable';
  } catch (error) {
    apiLogger.warn(
      `[discord] Account-link DM dedupe check failed for ${discordUserId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'unavailable';
  }
}

export async function markAccountLinkDmSent(
  discordUserId: string,
): Promise<void> {
  try {
    await getRedis().set(
      accountLinkDmSlotKey(discordUserId),
      ACCOUNT_LINK_DM_SLOT_SENT,
      'EX',
      ACCOUNT_LINK_DM_DEDUPE_TTL_SECONDS,
    );
  } catch (error) {
    apiLogger.warn(
      `[discord] Failed to mark account-link DM sent for ${discordUserId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function releaseAccountLinkDmSlot(
  discordUserId: string,
): Promise<void> {
  await getRedis()
    .del(accountLinkDmSlotKey(discordUserId))
    .catch(() => undefined);
}

async function waitForAccountLinkDmSettlement(
  discordUserId: string,
): Promise<'sent' | 'released' | 'timeout'> {
  const timeoutMs = accountLinkDmInFlightWait.timeoutMs;
  const intervalMs = accountLinkDmInFlightWait.intervalMs;
  const sleep = accountLinkDmInFlightWait.sleep;
  const key = accountLinkDmSlotKey(discordUserId);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    let value: string | null;
    try {
      value = await getRedis().get(key);
    } catch {
      return 'timeout';
    }
    if (value === null) {
      return 'released';
    }
    if (
      value === ACCOUNT_LINK_DM_SLOT_SENT ||
      value === ACCOUNT_LINK_DM_SLOT_LEGACY
    ) {
      return 'sent';
    }
    await sleep(intervalMs);
  }

  try {
    const finalValue = await getRedis().get(key);
    if (finalValue === null) {
      return 'released';
    }
    if (
      finalValue === ACCOUNT_LINK_DM_SLOT_SENT ||
      finalValue === ACCOUNT_LINK_DM_SLOT_LEGACY
    ) {
      return 'sent';
    }
  } catch {
    // fall through to timeout
  }
  return 'timeout';
}

export async function promptDiscordAccountLink(input: {
  provider: DiscordCommunicationProvider;
  applicationId: string;
  channel: DiscordChannelContext;
  discordUserId: string;
  interaction?: {
    interaction: DiscordInteraction;
    interactionDeferred: boolean;
  };
  replyToMessageId?: string;
}): Promise<void> {
  if (input.channel.isDirectMessage) {
    await replyToDiscordEvent({
      provider: input.provider,
      applicationId: input.applicationId,
      channel: input.channel,
      ...(input.interaction ? { interaction: input.interaction } : {}),
      text: await buildDiscordLinkRequiredMessage(),
      ...(input.replyToMessageId
        ? { replyToMessageId: input.replyToMessageId }
        : {}),
    });
    return;
  }

  let dmPromptSent = false;
  let slot = await claimAccountLinkDmSlot(input.discordUserId);

  if (slot === 'sent_recently') {
    dmPromptSent = true;
  } else if (slot === 'in_flight') {
    const settlement = await waitForAccountLinkDmSettlement(
      input.discordUserId,
    );
    if (settlement === 'sent') {
      dmPromptSent = true;
    } else if (settlement === 'released') {
      slot = await claimAccountLinkDmSlot(input.discordUserId);
      if (slot === 'sent_recently') {
        dmPromptSent = true;
      } else if (slot === 'in_flight') {
        throw new DiscordApiError({
          method: 'POST',
          path: '/users/@me/channels',
          status: 503,
          message: 'Account-link DM delivery still in progress',
        });
      }
    } else {
      throw new DiscordApiError({
        method: 'POST',
        path: '/users/@me/channels',
        status: 503,
        message: 'Account-link DM delivery still in progress',
      });
    }
  }

  if (!dmPromptSent) {
    try {
      const dmChannel = await input.provider.createDirectMessage(
        input.discordUserId,
      );
      await input.provider.postMessage({
        channelId: dmChannel.id,
        text: await buildDiscordLinkRequiredMessage(),
      });
      dmPromptSent = true;
      if (slot === 'claimed') {
        await markAccountLinkDmSent(input.discordUserId);
      }
    } catch (error) {
      if (slot === 'claimed') {
        await releaseAccountLinkDmSlot(input.discordUserId);
      }
      if (!isDiscordDmBlockedError(error)) {
        throw error;
      }
      apiLogger.info(
        `[discord] Could not DM link prompt to ${input.discordUserId} (DMs blocked)`,
      );
    }
  }

  await replyToDiscordEvent({
    provider: input.provider,
    applicationId: input.applicationId,
    channel: input.channel,
    ...(input.interaction ? { interaction: input.interaction } : {}),
    text: buildAccountLinkThreadReplyText({
      dmPromptSent,
      accountLabel: DISCORD_ACCOUNT_LABEL,
      fallbackInstruction: await appendAccountLinkHelpText(
        buildDiscordAccountLinkFallbackInstruction(),
      ),
    }),
    ...(input.replyToMessageId
      ? { replyToMessageId: input.replyToMessageId }
      : {}),
  });
}
