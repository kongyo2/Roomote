import { unstable_cache } from 'next/cache';
import {
  generateTrackedNonTaskObject,
  NON_TASK_INFERENCE_SURFACES,
} from '@roomote/cloud-agents/server/non-task-provider-usage';
import { ACP_ENVELOPE_EVENT_TYPES } from '@roomote/types';
import { z } from 'zod';

import { COMPOSER_SUGGESTION_HISTORY_LIMIT } from './composer-suggestion-history';

const MAX_CONVERSATION_CHARS = 60_000;

const MIN_MESSAGES_FOR_SUGGESTION = 2;

const CACHE_TTL_SECONDS = 24 * 60 * 60;

const MAX_SUGGESTION_CHARS = 100;

const MAX_SUGGESTION_WORDS = 12;
const composerSuggestionSchema = z.object({
  suggestion: z.string().trim().min(1).max(300),
});

const SUGGESTION_PROMPT = `You suggest the next message a user might send to Roomote, an AI coding agent, in an ongoing task conversation.

Propose ONE short follow-up message the user is most likely to want to send next.

Rules:
- Always suggest something. If the next step is uncertain, pick the most plausible concrete one rather than generic filler like "keep going" or "looks good".
- Keep it to 5-10 words, on a single line, with no surrounding quotes, markdown, or emoji.
- Write it as an instruction or question addressed to the agent, mimicking the voice and tone of the user's previous messages: match their casing, punctuation, formality, and phrasing habits so it reads like something they would actually type.
- Make it specific to this conversation (reference the actual work).
- Prefer a concrete next step: verifying the result, extending the change, covering a gap the agent mentioned, or shipping.
`;

const SUGGESTABLE_EVENT_TYPES = new Set<string>([
  ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
  ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
]);

type SuggestableMessage = {
  id?: string | number;
  eventType: string;
  role?: string | null;
  text?: string | null;
};

function getSuggestableMessages<T extends SuggestableMessage>(
  messages: T[],
): T[] {
  return messages
    .filter((m) => m.text && m.text.trim().length > 0)
    .filter((m) => SUGGESTABLE_EVENT_TYPES.has(m.eventType))
    .slice(-COMPOSER_SUGGESTION_HISTORY_LIMIT);
}

function buildConversationText(messages: SuggestableMessage[]): string {
  const lines: string[] = [];
  let totalChars = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    const lineText = message.text?.trim();

    if (!lineText) {
      continue;
    }

    const speaker = message.role === 'user' ? 'User' : 'Roomote';
    const line = `${speaker}: ${lineText}\n\n`;

    if (totalChars + line.length > MAX_CONVERSATION_CHARS) {
      break;
    }

    lines.unshift(line);
    totalChars += line.length;
  }

  return lines.join('');
}

function normalizeSuggestion(
  raw: string,
  {
    maxWords = MAX_SUGGESTION_WORDS,
    maxChars = MAX_SUGGESTION_CHARS,
  }: { maxWords?: number; maxChars?: number } = {},
): string | null {
  let text = raw.replace(/\s+/g, ' ').trim();

  if (
    text.length > 1 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")))
  ) {
    text = text.slice(1, -1).trim();
  }

  if (!text) {
    return null;
  }

  if (text.split(' ').length > maxWords || text.length > maxChars) {
    return null;
  }

  return text;
}

async function generateSuggestion(
  prompt: string,
  userId: string | null,
  taskId: string | null,
  fastConversationId: string | null,
): Promise<string> {
  const { object } = await generateTrackedNonTaskObject({
    userId,
    taskId,
    fastConversationId,
    surface: NON_TASK_INFERENCE_SURFACES.composerSuggestionGeneration,
    maxOutputTokens: 256,
    prompt,
    schema: composerSuggestionSchema,
  });

  return object.suggestion;
}

export type ComposerSuggestionResult = {
  suggestion: string | null;
  messageCount: number;
};

export async function suggestNextComposerMessage({
  messages,
  cacheScope,
  userId,
  taskId = null,
  fastConversationId = null,
  context = null,
  contextRevision = null,
}: {
  messages: SuggestableMessage[];
  cacheScope: string;
  userId: string | null;
  taskId?: string | null;
  fastConversationId?: string | null;
  context?: string | null;
  contextRevision?: string | null;
}): Promise<ComposerSuggestionResult> {
  let messageCount = 0;

  try {
    const suggestable = getSuggestableMessages(messages);
    messageCount = suggestable.length;

    if (messageCount < MIN_MESSAGES_FOR_SUGGESTION) {
      return { suggestion: null, messageCount };
    }

    const conversationText = buildConversationText(suggestable);
    const assistantMessages = suggestable.filter(
      (m) => m.eventType === ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
    );
    const newestAssistant = assistantMessages.at(-1);
    const generationKey = String(
      newestAssistant?.id ?? assistantMessages.length,
    );

    const generator = unstable_cache(
      (prompt: string) =>
        generateSuggestion(prompt, userId, taskId, fastConversationId),
      ['composer-suggestion', cacheScope, generationKey, contextRevision ?? ''],
      {
        revalidate: CACHE_TTL_SECONDS,
        tags: [`composer-suggestion:${cacheScope}`],
      },
    );

    const contextBlock = context?.trim() ? `${context.trim()}\n\n` : '';
    const suggestion = await generator(
      `${SUGGESTION_PROMPT}\n${contextBlock}Here is the conversation:\n${conversationText}`,
    );

    return { suggestion: normalizeSuggestion(suggestion), messageCount };
  } catch (error) {
    console.error('Error generating composer suggestion:', error);
    return { suggestion: null, messageCount };
  }
}
