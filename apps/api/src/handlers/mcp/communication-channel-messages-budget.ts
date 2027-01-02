import type {
  CommunicationChannelMessagesPayload,
  CommunicationLookupMessage,
} from './communication-message-lookup-types';

export const CHANNEL_MESSAGES_RESULT_BUDGET_CHARS = 36_000;

const MESSAGE_INDENT_CHARS = 4;

function serializedSize(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

function estimateMessageSize(message: CommunicationLookupMessage): number {
  const text = JSON.stringify(message, null, 2);
  const lineCount = text.split('\n').length;
  return text.length + lineCount * MESSAGE_INDENT_CHARS + 2;
}

export type BudgetedCommunicationChannelMessagesPayload =
  CommunicationChannelMessagesPayload & {
    truncated?: true;
    omittedMessageCount?: number;
    nextLatest?: string;
    note?: string;
  };

export function applyChannelMessagesResultBudget(
  payload: CommunicationChannelMessagesPayload,
  budgetChars: number = CHANNEL_MESSAGES_RESULT_BUDGET_CHARS,
): BudgetedCommunicationChannelMessagesPayload {
  if (serializedSize(payload) <= budgetChars) {
    return payload;
  }

  const { messages } = payload;
  const baseSize = serializedSize({ ...payload, messages: [] });
  let keep = 0;
  let used = baseSize;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const size = estimateMessageSize(messages[index]!);
    if (used + size > budgetChars && keep > 0) {
      break;
    }
    used += size;
    keep += 1;
  }

  let kept = messages.slice(messages.length - keep);
  const build = (
    subset: CommunicationLookupMessage[],
  ): BudgetedCommunicationChannelMessagesPayload => {
    const omitted = messages.length - subset.length;
    const newestOmitted = messages[omitted - 1];
    return {
      ...payload,
      messageCount: subset.length,
      messages: subset,
      truncated: true,
      omittedMessageCount: omitted,
      ...(newestOmitted ? { nextLatest: newestOmitted.id } : {}),
      ...(newestOmitted
        ? {
            sizeContinuation: {
              ...(payload.requestedOldest
                ? { oldest: payload.requestedOldest }
                : {}),
              latest: newestOmitted.id,
              ...(payload.provider === 'slack'
                ? {
                    historyLatest:
                      payload.requestedHistoryLatest ?? payload.requestedLatest,
                  }
                : {}),
            },
          }
        : {}),
      note: [
        `Result truncated to the newest ${subset.length} of ${messages.length} messages. Call again with sizeContinuation and the same channel/provider. Retain historyContinuation independently; process all further continuations with their own bounds and deduplicate by ID.`,
        payload.note,
      ]
        .filter(Boolean)
        .join(' '),
    };
  };

  let result = build(kept);
  while (kept.length > 1 && serializedSize(result) > budgetChars) {
    kept = kept.slice(1);
    result = build(kept);
  }

  return result;
}
