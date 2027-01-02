import { ACP_ENVELOPE_EVENT_TYPES } from '@roomote/types';

const TRIED_MODELS_CLOSING = /\n\nModels tried: [^\s,]+(?:, [^\s,]+)+\.$/u;

const insideFence = (text: string) =>
  (text.match(/^```/gmu)?.length ?? 0) % 2 === 1;

type FastReply = {
  role: string | null;
  eventType: string | null;
  metadata: Record<string, unknown> | null;
};

export function isFailedFastReply(message: FastReply, text = ''): boolean {
  if (
    message.role !== 'assistant' ||
    message.eventType !== ACP_ENVELOPE_EVENT_TYPES.AssistantMessage
  ) {
    return false;
  }

  if (message.metadata?.setupTurnFailed === true) return true;

  return TRIED_MODELS_CLOSING.test(text) && !insideFence(text);
}

export function isActiveRetryNotice(message: FastReply): boolean {
  return (
    message.role === 'assistant' &&
    message.eventType === ACP_ENVELOPE_EVENT_TYPES.AssistantMessage &&
    message.metadata?.inferenceRetryNotice === true &&
    message.metadata.inferenceRetryActive === true
  );
}
