import type { CommunicationMessageButton } from '@roomote/communication';
import {
  buildSetupSuggestionsInlineIntroText,
  SETUP_SUGGESTIONS_TELEGRAM_START_INSTRUCTION,
} from '@roomote/communication/chat-messages';
import {
  and,
  claimWorkItem,
  db,
  eq,
  resolveTelegramRuntimeCredentials,
  trackedMessages,
} from '@roomote/db/server';
import { enqueueTelegramSuggestedTasksOnboardingFollowup } from '@roomote/sdk/server';

import { apiLogger } from '../../logging.js';
import {
  buildInlineSuggestionIdeaLines,
  buildSharedMessageSuggestionRows,
  hasTrackedSetupSuggestionMessages,
  insertSetupSuggestionMessageRows,
  MAX_SETUP_SUGGESTIONS,
  scheduleSuggestedTasksFollowupBestEffort,
  type SetupSuggestionSummary,
} from '../tasks/setup-suggestion-lifecycle.js';
import { findTelegramPrimaryChatId } from './primary-chat.js';
import { postTelegramMessageInNewTopicBestEffort } from './replies.js';

const SUGGESTION_CALLBACK_PREFIX = 'idea:';

function buildTelegramSuggestionCallbackData(suggestionId: string): string {
  return `${SUGGESTION_CALLBACK_PREFIX}${suggestionId}`;
}

export function parseTelegramSuggestionCallbackData(
  data: string,
): string | null {
  if (!data.startsWith(SUGGESTION_CALLBACK_PREFIX)) {
    return null;
  }

  const suggestionId = data.slice(SUGGESTION_CALLBACK_PREFIX.length).trim();

  return suggestionId || null;
}

export async function postSetupTaskSuggestionsToTelegram(params: {
  sourceTaskId: string;
  createdByUserId: string | null;
  suggestions: SetupSuggestionSummary[];
}): Promise<void> {
  const { sourceTaskId, createdByUserId, suggestions } = params;

  if (!createdByUserId || suggestions.length === 0) {
    return;
  }

  const { botToken } = await resolveTelegramRuntimeCredentials();

  if (!botToken) {
    return;
  }

  const chatId = await findTelegramPrimaryChatId();

  if (!chatId) {
    apiLogger.debug(
      `[SetupSuggestionLifecycle] Skip Telegram suggestion post because no primary chat is captured for sourceTaskId=${sourceTaskId}`,
    );
    return;
  }

  if (await hasTrackedSetupSuggestionMessages(sourceTaskId)) {
    apiLogger.debug(
      `[SetupSuggestionLifecycle] Skip Telegram suggestion post because tracked messages already exist for sourceTaskId=${sourceTaskId}`,
    );
    return;
  }

  const limitedSuggestions = suggestions.slice(0, MAX_SETUP_SUGGESTIONS);
  const introLines = [
    buildSetupSuggestionsInlineIntroText({
      startInstruction: SETUP_SUGGESTIONS_TELEGRAM_START_INSTRUCTION,
    }),
    '',
    ...buildInlineSuggestionIdeaLines(limitedSuggestions),
  ];
  const buttons: CommunicationMessageButton[][] = limitedSuggestions.map(
    (suggestion, index) => [
      {
        text: `▶️ Start idea ${index + 1}`,
        callbackData: buildTelegramSuggestionCallbackData(suggestion.id),
      },
    ],
  );
  const posted = await postTelegramMessageInNewTopicBestEffort({
    chatId,
    topicName: 'Suggested tasks',
    text: introLines.join('\n'),
    textFormat: 'markdown',
    buttons,
  });

  if (!posted) {
    return;
  }

  await insertSetupSuggestionMessageRows(
    buildSharedMessageSuggestionRows({
      surface: 'telegram',
      messageId: posted.messageId,
      channelId: chatId,
      sourceTaskId,
      createdByUserId,
      suggestions: limitedSuggestions,
    }),
  );

  apiLogger.debug(
    `[SetupSuggestionLifecycle] Published ${limitedSuggestions.length} setup suggestions to Telegram chat ${chatId} for sourceTaskId=${sourceTaskId}`,
  );

  await scheduleSuggestedTasksFollowupBestEffort({
    surfaceLabel: 'Telegram',
    sourceTaskId,
    enqueue: () =>
      enqueueTelegramSuggestedTasksOnboardingFollowup({
        chatId,
        ...(posted.threadId ? { threadId: posted.threadId } : {}),
        introMessageId: posted.messageId,
        sourceTaskId,
      }),
  });
}

export async function claimTelegramSuggestionLaunch(input: {
  suggestionId: string;
  chatId: string;
}): Promise<{
  id: string;
  title: string;
  brief: string | null;
  investigationContext: string | null;
  targetRepositoryFullName: string | null;
  targetEnvironmentId?: string | null;
  launchTarget?: string;
  usesRouterLaunch: boolean;
  sourceTaskId: string | null;
  originSessionId?: unknown;
  launchClaimedAt: Date;
} | null> {
  const trackedCard = await db.query.trackedMessages.findFirst({
    where: and(
      eq(trackedMessages.kind, 'suggestion_card'),
      eq(trackedMessages.channelId, input.chatId),
      eq(trackedMessages.workItemId, input.suggestionId),
    ),
    columns: { id: true, metadata: true },
  });

  if (!trackedCard) {
    return null;
  }

  const claimed = await claimWorkItem(db, { id: input.suggestionId });

  if (!claimed) {
    return null;
  }

  const routed = trackedCard.metadata?.launchRouting === 'router';

  return {
    id: claimed.id,
    title: claimed.title,
    brief: claimed.brief,
    investigationContext: routed ? null : claimed.investigationContext,
    targetRepositoryFullName: routed ? null : claimed.targetRepositoryFullName,
    targetEnvironmentId: routed ? null : claimed.targetEnvironmentId,
    ...(!routed && typeof trackedCard.metadata?.launchTarget === 'string'
      ? { launchTarget: trackedCard.metadata.launchTarget }
      : {}),
    usesRouterLaunch: routed,
    sourceTaskId: claimed.sourceTaskId,
    originSessionId: trackedCard.metadata?.originSessionId,
    launchClaimedAt: claimed.launchClaimedAt,
  };
}
