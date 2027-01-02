import {
  getDiscordMessageContent,
  getDiscordMessageMentions,
  isDiscordBotMentioned,
  type DiscordMessage,
  type DiscordUser,
} from '@roomote/communication/discord-event';

import {
  compareBigIntMessageIds,
  resolveUnmentionedThreadReplyRouting,
  type UnmentionedThreadHistoryMessage,
  type UnmentionedThreadMention,
} from '../shared/unmentioned-thread-reply.js';
import type { DiscordThreadHistoryMessage } from './thread-context.js';

const DISCORD_USER_MENTION_PATTERN = /<@!?(\d+)>/gu;

function getMentionedDiscordUserIds(text: string): string[] {
  return Array.from(text.matchAll(DISCORD_USER_MENTION_PATTERN))
    .map((match) => match[1])
    .filter((userId): userId is string => Boolean(userId));
}

function getDiscordMentionsForJudgment(
  text: string,
  botUserId: string | undefined,
): UnmentionedThreadMention[] {
  return Array.from(text.matchAll(DISCORD_USER_MENTION_PATTERN)).map(
    (match) => ({
      token: match[0],
      userId: match[1] ?? null,
      isBot: Boolean(botUserId) && match[1] === botUserId,
    }),
  );
}

function mentionsDiscordBotInText(
  text: string,
  botUserId: string | undefined,
): boolean {
  if (!botUserId) return false;
  return getMentionedDiscordUserIds(text).includes(botUserId);
}

function mentionsDiscordUserOtherThanBotWithoutMentioningBot(
  text: string,
  mentions: DiscordUser[],
  botUserId: string | undefined,
): boolean {
  const mentionedUserIds = new Set([
    ...getMentionedDiscordUserIds(text),
    ...mentions.map((mention) => mention.id),
  ]);
  return mentionedUserIds.size > 0 && !mentionedUserIds.has(botUserId ?? '');
}

export function mentionsDiscordUserOtherThanBotOrUser(
  text: string,
  botUserId: string | undefined,
  discordUserId: string | null | undefined,
): boolean {
  return getMentionedDiscordUserIds(text).some(
    (userId) => userId !== botUserId && userId !== discordUserId,
  );
}

function isHumanAuthoredHistoryMessage(
  message: DiscordThreadHistoryMessage,
  botUserId: string | undefined,
): boolean {
  return (
    !message.botId &&
    Boolean(message.user) &&
    message.user !== botUserId &&
    message.user !== 'unknown'
  );
}

function toSharedHistoryMessages(
  threadMessages: DiscordThreadHistoryMessage[],
  botUserId: string,
): UnmentionedThreadHistoryMessage[] {
  return threadMessages.map((message) => {
    const isBot = message.botId === botUserId;
    const isHuman = isHumanAuthoredHistoryMessage(message, botUserId);
    return {
      id: message.id,
      authorUserId: isHuman ? message.user : isBot ? botUserId : null,
      isBot,
      mentionsBot: mentionsDiscordBotInText(message.text, botUserId),
      mentionsSomebodyElse: mentionsDiscordUserOtherThanBotOrUser(
        message.text,
        botUserId,
        message.user,
      ),
      text: message.text,
      mentions: getDiscordMentionsForJudgment(message.text, botUserId),
    };
  });
}

type UnmentionedDiscordThreadReplyRoutingDecision =
  | { shouldRoute: false }
  | {
      shouldRoute: true;
      addressedToRoomote?: true;
    };

export async function shouldRouteUnmentionedDiscordThreadReplyToAgent(params: {
  message: DiscordMessage;
  botUserId: string | undefined;
  mappedUserId: string | null;
  isRoomoteThread: boolean;
  ownedThreadUserId: string | null | undefined;
  isAutomationReportThread?: boolean;
  isOpenConversationThread?: boolean;
  peerConversationsEnabled?: boolean;
  fetchThreadMessages: () => Promise<DiscordThreadHistoryMessage[] | null>;
}): Promise<UnmentionedDiscordThreadReplyRoutingDecision> {
  const { message, botUserId } = params;
  const senderDiscordUserId = message.author?.id;

  if (!senderDiscordUserId || message.author?.bot) {
    return { shouldRoute: false };
  }

  if (!message.guild_id || isDiscordBotMentioned(message, botUserId)) {
    return { shouldRoute: false };
  }

  if (!params.mappedUserId || !botUserId) {
    return { shouldRoute: false };
  }

  const eventMentionsSomebodyElse =
    mentionsDiscordUserOtherThanBotWithoutMentioningBot(
      getDiscordMessageContent(message),
      getDiscordMessageMentions(message),
      botUserId,
    );
  if (
    eventMentionsSomebodyElse &&
    !(params.peerConversationsEnabled && params.isOpenConversationThread)
  ) {
    return { shouldRoute: false };
  }

  if (!params.isRoomoteThread) {
    return { shouldRoute: false };
  }

  const threadMessages = await params.fetchThreadMessages();

  if (!threadMessages || threadMessages.length === 0) {
    return { shouldRoute: false };
  }

  const rootMessage = threadMessages.find(
    (historyMessage) => historyMessage.id === message.channel_id,
  );
  const isThreadRootAuthor =
    Boolean(rootMessage) &&
    isHumanAuthoredHistoryMessage(rootMessage!, botUserId) &&
    rootMessage!.user === senderDiscordUserId;

  const decision = await resolveUnmentionedThreadReplyRouting({
    eventMessageId: message.id,
    eventText: getDiscordMessageContent(message),
    eventMentions: getDiscordMentionsForJudgment(
      getDiscordMessageContent(message),
      botUserId,
    ),
    senderUserId: senderDiscordUserId,
    isThreadTaskOwner:
      Boolean(params.ownedThreadUserId) &&
      params.ownedThreadUserId === params.mappedUserId,
    isThreadRootAuthor,
    isAutomationReportThread: params.isAutomationReportThread,
    isOpenConversationThread: params.isOpenConversationThread,
    allowPeerConversationMessages:
      params.peerConversationsEnabled === true &&
      params.isOpenConversationThread === true,
    eventMentionsSomebodyElse,
    threadMessages: toSharedHistoryMessages(threadMessages, botUserId),
    compareMessageIds: compareBigIntMessageIds,
  });

  if (!decision.shouldRoute) {
    return { shouldRoute: false };
  }
  return {
    shouldRoute: true,
    ...(decision.routedByJudgmentModel
      ? { addressedToRoomote: true as const }
      : {}),
  };
}
