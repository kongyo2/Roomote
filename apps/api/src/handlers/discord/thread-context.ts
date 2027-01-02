import { appendAttachmentTextsToPromptText } from '@roomote/cloud-agents';
import {
  isDiscordAudioAttachment,
  type DiscordAttachment,
} from '@roomote/communication/discord-event';
import type { DiscordCommunicationProvider } from '@roomote/communication/discord-provider';
import {
  wrapCommunicationMessage,
  type QueuedCommunicationMessage,
} from '@roomote/types';

import { processDiscordAttachments } from './attachments.js';
import {
  claimUndeliveredDiscordThreadMessages,
  markDiscordThreadMessagesDelivered,
} from './thread-delivery.js';

export type DiscordThreadHistoryMessage = {
  id: string;
  user: string;
  username?: string;
  text: string;
  botId?: string;
  attachments: DiscordAttachment[];
};

function escapeDiscordPromptContent(value: string): string {
  return value
    .replaceAll('&', '&' + 'amp;')
    .replaceAll('<', '&' + 'lt;')
    .replaceAll('>', '&' + 'gt;');
}

function compareDiscordSnowflakes(left: string, right: string): number {
  try {
    const leftId = BigInt(left);
    const rightId = BigInt(right);
    if (leftId === rightId) return 0;
    return leftId < rightId ? -1 : 1;
  } catch {
    return left.localeCompare(right);
  }
}

function messageDisplayName(message: DiscordThreadHistoryMessage): string {
  return (message.username?.trim() || message.user || 'Unknown').trim();
}

function messageHasThreadDeliveryContent(
  message: DiscordThreadHistoryMessage,
): boolean {
  return message.text.trim().length > 0 || message.attachments.length > 0;
}

function formatDiscordThreadContextEntry(
  message: DiscordThreadHistoryMessage,
): string | null {
  const displayName = messageDisplayName(message);
  if (!displayName) return null;

  const text = message.text.trim();
  const attachmentNames = message.attachments
    .map((attachment) => attachment.filename?.trim())
    .filter((name): name is string => Boolean(name));
  const attachmentLabel =
    attachmentNames.length > 0
      ? `[attached: ${attachmentNames.join(', ')}]`
      : '';
  const body = [text, attachmentLabel].filter(Boolean).join(' ');
  if (!body) return null;

  return `${escapeDiscordPromptContent(displayName)}: ${escapeDiscordPromptContent(body)}`;
}

export function formatDiscordThreadContext(input: {
  messages: DiscordThreadHistoryMessage[];
  currentMessageId: string;
  includeCurrentMessage?: boolean;
}): string | undefined {
  const earlier = input.messages.filter(
    (message) =>
      (input.includeCurrentMessage
        ? compareDiscordSnowflakes(message.id, input.currentMessageId) <= 0
        : compareDiscordSnowflakes(message.id, input.currentMessageId) < 0) &&
      messageHasThreadDeliveryContent(message),
  );
  if (earlier.length === 0) return undefined;

  const entries = earlier
    .map((message) => formatDiscordThreadContextEntry(message))
    .filter((entry): entry is string => entry !== null);
  if (entries.length === 0) return undefined;

  return `<thread_context>\n${entries.join('\n\n')}\n</thread_context>`;
}

function formatDiscordReplyingTo(input: {
  displayName: string;
  text: string;
  messageId: string;
}): string {
  return `<replying_to ts="${escapeDiscordPromptContent(input.messageId)}">\n${escapeDiscordPromptContent(input.displayName)}: ${escapeDiscordPromptContent(input.text.trim())}\n</replying_to>`;
}

export function toDiscordAttachmentsFromHistory(
  messages: DiscordThreadHistoryMessage[],
  options?: { excludeMessageId?: string },
): DiscordAttachment[] {
  const attachments: DiscordAttachment[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (options?.excludeMessageId && message.id === options.excludeMessageId) {
      continue;
    }
    for (const attachment of message.attachments) {
      if (!attachment.url || seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      attachments.push(attachment);
    }
  }
  return attachments;
}

function toDiscordThreadHistoryMessage(message: {
  id: string;
  user: string;
  username?: string;
  text: string;
  botId?: string;
  files?: Array<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
    url?: string;
  }>;
}): DiscordThreadHistoryMessage {
  return {
    id: message.id,
    user: message.user,
    ...(message.username ? { username: message.username } : {}),
    text: message.text,
    ...(message.botId ? { botId: message.botId } : {}),
    attachments: (message.files ?? [])
      .filter((file) => Boolean(file.url?.trim()))
      .map((file) => ({
        id: file.id,
        filename: file.name,
        size: file.size,
        url: file.url!,
        ...(file.mimeType && file.mimeType !== 'application/octet-stream'
          ? { content_type: file.mimeType }
          : {}),
      })),
  };
}

export async function fetchDiscordRepliedToMessageBestEffort(input: {
  provider: DiscordCommunicationProvider;
  channelId: string;
  messageId: string;
}): Promise<DiscordThreadHistoryMessage | null> {
  try {
    const message = await input.provider.fetchMessage({
      channelId: input.channelId,
      messageId: input.messageId,
    });
    return toDiscordThreadHistoryMessage(message);
  } catch (error) {
    console.warn(
      `[discord] Failed to fetch replied-to message ${input.messageId} in ${input.channelId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

export function mergeDiscordRepliedToMessage(input: {
  messages: DiscordThreadHistoryMessage[];
  repliedTo: DiscordThreadHistoryMessage | null | undefined;
}): DiscordThreadHistoryMessage[] {
  if (!input.repliedTo) return input.messages;
  if (input.messages.some((message) => message.id === input.repliedTo!.id)) {
    return input.messages;
  }
  const next = [...input.messages, input.repliedTo];
  next.sort((left, right) => compareDiscordSnowflakes(left.id, right.id));
  return next;
}

export async function fetchDiscordThreadHistoryBestEffort(input: {
  provider: DiscordCommunicationProvider;
  channelId: string;
  parentChannelId?: string;
}): Promise<DiscordThreadHistoryMessage[]> {
  const MAX_THREAD_HISTORY_MESSAGES = 500;
  const PAGE_SIZE = 100;
  try {
    const collected: DiscordThreadHistoryMessage[] = [];
    let before: string | undefined;
    while (collected.length < MAX_THREAD_HISTORY_MESSAGES) {
      const result = await input.provider.fetchChannelMessages({
        channelId: input.channelId,
        ...(before ? { latest: before } : {}),
      });
      if (result.messages.length === 0) break;

      const page = result.messages.map(toDiscordThreadHistoryMessage);

      collected.unshift(...page);
      if (result.messages.length < PAGE_SIZE) break;
      before = page[0]?.id;
      if (!before) break;
    }

    let capped =
      collected.length > MAX_THREAD_HISTORY_MESSAGES
        ? collected.slice(-MAX_THREAD_HISTORY_MESSAGES)
        : collected;

    if (
      input.parentChannelId &&
      !collected.some((message) => message.id === input.channelId)
    ) {
      const starter = await Promise.resolve()
        .then(() =>
          input.provider.fetchMessage({
            channelId: input.parentChannelId!,
            messageId: input.channelId,
          }),
        )
        .catch(() => null);
      if (starter) {
        capped = [
          toDiscordThreadHistoryMessage(starter),
          ...capped.slice(
            Math.max(0, capped.length - (MAX_THREAD_HISTORY_MESSAGES - 1)),
          ),
        ];
      }
    }

    return capped;
  } catch (error) {
    console.warn(
      `[discord] Failed to fetch thread history for channel ${input.channelId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return [];
  }
}

export async function markDiscordThreadHistoryDelivered(input: {
  channelId: string;
  messageIds: string[];
}): Promise<void> {
  try {
    await markDiscordThreadMessagesDelivered(input.channelId, input.messageIds);
  } catch (error) {
    console.warn(
      `[discord] Failed to mark thread history delivered for ${input.channelId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

type DiscordContinuationPromptResult = {
  message: QueuedCommunicationMessage;
  claimedMessageIds: string[];
  channelId: string;
};

export async function buildDiscordContinuationPrompt(input: {
  provider: DiscordCommunicationProvider;
  channelId: string;
  parentChannelId?: string;
  botUserId?: string;
  queuedMessage: QueuedCommunicationMessage;
  claimUndelivered?: boolean;
  replyToMessageId?: string;
  replyToChannelId?: string;
  contextThroughMessageId?: string;
}): Promise<DiscordContinuationPromptResult> {
  const claimUndelivered = input.claimUndelivered !== false;
  const [historyBase, repliedToMessage] = await Promise.all([
    fetchDiscordThreadHistoryBestEffort({
      provider: input.provider,
      channelId: input.channelId,
      ...(input.parentChannelId
        ? { parentChannelId: input.parentChannelId }
        : {}),
    }),
    input.replyToMessageId
      ? fetchDiscordRepliedToMessageBestEffort({
          provider: input.provider,
          channelId:
            input.replyToChannelId ?? input.parentChannelId ?? input.channelId,
          messageId: input.replyToMessageId,
        })
      : Promise.resolve(null),
  ]);
  const history = mergeDiscordRepliedToMessage({
    messages: historyBase,
    repliedTo: repliedToMessage,
  });

  const contextMessageId =
    input.contextThroughMessageId ?? input.queuedMessage.ts;
  const includeContextMessage = Boolean(input.contextThroughMessageId);
  const isInContext = (messageId: string) =>
    includeContextMessage
      ? compareDiscordSnowflakes(messageId, contextMessageId) <= 0
      : compareDiscordSnowflakes(messageId, contextMessageId) < 0;
  const earlier = history.filter(
    (message) =>
      isInContext(message.id) && messageHasThreadDeliveryContent(message),
  );

  const ownBotEarlier = earlier.filter(
    (message) =>
      input.botUserId &&
      message.botId === input.botUserId &&
      message.text.trim().length > 0,
  );
  const latestOwnBotReply =
    ownBotEarlier.length > 0
      ? ownBotEarlier[ownBotEarlier.length - 1]
      : undefined;
  const explicitOwnBotReply =
    repliedToMessage &&
    input.botUserId &&
    repliedToMessage.botId === input.botUserId &&
    repliedToMessage.text.trim().length > 0
      ? repliedToMessage
      : undefined;
  const highlightedOwnBotReply = explicitOwnBotReply ?? latestOwnBotReply;

  const contextCandidates = earlier.filter((message) => {
    if (input.botUserId && message.botId === input.botUserId) {
      return message.attachments.length > 0;
    }
    return messageHasThreadDeliveryContent(message);
  });

  let claimedIds: string[] = [];
  if (claimUndelivered) {
    try {
      claimedIds = await claimUndeliveredDiscordThreadMessages(
        input.channelId,
        contextCandidates.map((message) => message.id),
      );
    } catch (error) {
      console.warn(
        `[discord] Failed to claim undelivered thread messages for ${input.channelId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      claimedIds = contextCandidates.map((message) => message.id);
    }
  } else {
    claimedIds = contextCandidates.map((message) => message.id);
  }

  const claimedSet = new Set(claimedIds);
  let claimedMessages = contextCandidates.filter((message) =>
    claimedSet.has(message.id),
  );

  if (
    repliedToMessage &&
    messageHasThreadDeliveryContent(repliedToMessage) &&
    isInContext(repliedToMessage.id) &&
    !(input.botUserId && repliedToMessage.botId === input.botUserId)
  ) {
    claimedMessages = mergeDiscordRepliedToMessage({
      messages: claimedMessages,
      repliedTo: repliedToMessage,
    });
  }

  if (
    repliedToMessage &&
    input.botUserId &&
    repliedToMessage.botId === input.botUserId &&
    repliedToMessage.attachments.length > 0 &&
    !claimedMessages.some((message) => message.id === repliedToMessage.id)
  ) {
    claimedMessages = mergeDiscordRepliedToMessage({
      messages: claimedMessages,
      repliedTo: repliedToMessage,
    });
  }

  const historyAttachments = toDiscordAttachmentsFromHistory(claimedMessages);
  const processedAttachments = historyAttachments.length
    ? historyAttachments.some(isDiscordAudioAttachment)
      ? await processDiscordAttachments(historyAttachments, {
          userId: input.queuedMessage.userId,
          userTextContext: input.queuedMessage.text,
        })
      : await processDiscordAttachments(historyAttachments)
    : { images: [], attachmentTexts: [], warnings: [] };
  for (const warning of processedAttachments.warnings) {
    console.warn(`[discord] Follow-up thread attachment warning: ${warning}`);
  }

  const threadContextMessages = claimedMessages
    .filter(
      (message) => !(input.botUserId && message.botId === input.botUserId),
    )
    .concat({
      id: input.queuedMessage.ts,
      user: input.queuedMessage.user,
      text: input.queuedMessage.text,
      attachments: [],
    });
  const threadContext = formatDiscordThreadContext({
    messages: threadContextMessages,
    currentMessageId: contextMessageId,
    ...(includeContextMessage ? { includeCurrentMessage: true } : {}),
  });

  const replyingToBlock =
    highlightedOwnBotReply &&
    formatDiscordReplyingTo({
      displayName: messageDisplayName(highlightedOwnBotReply),
      text: highlightedOwnBotReply.text,
      messageId: highlightedOwnBotReply.id,
    });

  const hasPriorBotReply = Boolean(highlightedOwnBotReply);
  const turnPolicy = {
    reactionsAllowed: hasPriorBotReply,
  };

  const textWithAttachments = appendAttachmentTextsToPromptText({
    text: input.queuedMessage.text,
    attachmentTexts: processedAttachments.attachmentTexts,
  });
  const allImages = [
    ...(input.queuedMessage.images ?? []),
    ...processedAttachments.images,
  ];

  const messageWithPolicy: QueuedCommunicationMessage = {
    ...input.queuedMessage,
    text: textWithAttachments,
    turnPolicy,
    ...(allImages.length ? { images: allImages } : {}),
  };

  const currentMessageBlock = wrapCommunicationMessage(
    'discord',
    messageWithPolicy,
  );

  const formattedPrompt = [threadContext, replyingToBlock, currentMessageBlock]
    .filter((part): part is string => Boolean(part?.trim()))
    .join('\n\n');

  return {
    message: {
      ...messageWithPolicy,
      formattedPrompt,
    },
    claimedMessageIds: claimedIds,
    channelId: input.channelId,
  };
}
