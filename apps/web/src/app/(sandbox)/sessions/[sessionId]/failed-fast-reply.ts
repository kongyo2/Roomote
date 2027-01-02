import { ACP_ENVELOPE_EVENT_TYPES } from '@roomote/types';

// The sentence that `formatTriedModelsText` writes, as the last paragraph.
const TRIED_MODELS_CLOSING = /\n\nModels tried: [^\s,]+(?:, [^\s,]+)+\.$/u;

const insideFence = (text: string) =>
  (text.match(/^```/gmu)?.length ?? 0) % 2 === 1;

/**
 * Fast sessions post a provider failure as an ordinary assistant text. Returns
 * true for such a message, so that the transcript can show it as an error.
 */
export function isFailedFastReply(
  message: {
    role: string | null;
    eventType: string | null;
    metadata: Record<string, unknown> | null;
  },
  text = '',
): boolean {
  if (
    message.role !== 'assistant' ||
    message.eventType !== ACP_ENVELOPE_EVENT_TYPES.AssistantMessage
  ) {
    return false;
  }

  // A failed setup turn adds advice after the list of models.
  if (message.metadata?.setupTurnFailed === true) return true;

  return TRIED_MODELS_CLOSING.test(text) && !insideFence(text);
}
