export function buildTelegramMessagePermalink(params: {
  chatId?: string | null;
  messageId?: string | null;
  threadId?: string | null;
  botUsername?: string | null;
}): string | null {
  const chatId = params.chatId?.trim();
  const messageId = params.messageId?.trim();

  if (!chatId) {
    return null;
  }

  const supergroupMatch = chatId.match(/^-100(\d+)$/);

  if (supergroupMatch) {
    if (!messageId) {
      return null;
    }

    const internalId = supergroupMatch[1]!;
    const threadId = params.threadId?.trim();

    if (threadId) {
      return `https://t.me/c/${internalId}/${threadId}/${messageId}`;
    }

    return `https://t.me/c/${internalId}/${messageId}`;
  }

  const botUsername = params.botUsername?.trim().replace(/^@/, '');

  if (botUsername) {
    return `https://t.me/${botUsername}`;
  }

  return null;
}
