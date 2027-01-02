export function buildTeamsMessagePermalink(params: {
  conversationId?: string | null;
  messageId?: string | null;
  tenantId?: string | null;
  botAppId?: string | null;
}): string | null {
  const conversationId = params.conversationId?.trim();
  const tenantId = params.tenantId?.trim();
  const tenantQuery = tenantId
    ? `?tenantId=${encodeURIComponent(tenantId)}`
    : '';

  if (conversationId && conversationId.startsWith('a:')) {
    const botAppId = params.botAppId?.trim();
    if (!botAppId) {
      return null;
    }
    return `https://teams.microsoft.com/l/app/${encodeURIComponent(botAppId)}${tenantQuery}`;
  }

  const messageId = params.messageId?.trim();

  if (!conversationId || !messageId) {
    return null;
  }

  const baseUrl = `https://teams.microsoft.com/l/message/${encodeURIComponent(conversationId)}/${encodeURIComponent(messageId)}`;

  return tenantId
    ? `${baseUrl}?tenantId=${encodeURIComponent(tenantId)}`
    : baseUrl;
}
