import { getFastAgentParentFromPayload } from '@roomote/types';

export function getLinearSessionIdFromResumePayload(
  payload: unknown,
): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const queuedLinearMessages = (payload as { queuedLinearMessages?: unknown })
    .queuedLinearMessages;

  if (!Array.isArray(queuedLinearMessages)) {
    return null;
  }

  for (const message of queuedLinearMessages) {
    if (message && typeof message === 'object') {
      const sessionId = (message as { sessionId?: unknown }).sessionId;

      if (typeof sessionId === 'string' && sessionId.trim()) {
        return sessionId;
      }
    }
  }

  return null;
}

export function getLinearFastParentSessionId(payload: unknown): string | null {
  const parent = getFastAgentParentFromPayload(payload);
  return parent?.conversation.surface === 'linear'
    ? parent.conversation.replyTarget.channelId
    : null;
}
