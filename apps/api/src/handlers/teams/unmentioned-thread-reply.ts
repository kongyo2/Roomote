import {
  type TeamsActivity,
  type TeamsActivityCommunicationMetadata,
  getTeamsActivityMentions,
  isTeamsBotMentioned,
  isTeamsMessageActivity,
  isTeamsPersonalConversation,
  teamsActivityMentionsUserOtherThanBot,
} from '@roomote/communication/teams-activity';
import type {
  TeamsGraphMessage,
  TeamsGraphMessageMention,
} from '@roomote/communication/teams-graph-client';

import {
  compareNumericMessageIds,
  resolveUnmentionedThreadReplyRouting,
  type UnmentionedThreadHistoryMessage,
} from '../shared/unmentioned-thread-reply.js';
import {
  findLatestTeamsThreadTaskRun,
  findTaskBackedTeamsAutomationReportRun,
} from './find-active-teams-run.js';

function normalizeTeamsAppIdentifier(
  value: string | undefined | null,
): string | undefined {
  const trimmed = value?.trim().toLowerCase();

  if (!trimmed) {
    return undefined;
  }

  return trimmed.startsWith('28:') ? trimmed.slice('28:'.length) : trimmed;
}

function isBotGraphMention(
  mention: TeamsGraphMessageMention,
  normalizedBotAppId: string,
): boolean {
  return (
    normalizeTeamsAppIdentifier(mention.applicationId) === normalizedBotAppId
  );
}

function isBotAuthoredGraphMessage(
  message: TeamsGraphMessage,
  normalizedBotAppId: string,
): boolean {
  return (
    normalizeTeamsAppIdentifier(message.authorApplicationId) ===
    normalizedBotAppId
  );
}

function isHumanAuthoredGraphMessage(message: TeamsGraphMessage): boolean {
  return Boolean(message.authorUserId) && !message.authorApplicationId;
}

function toSharedHistoryMessages(
  threadMessages: TeamsGraphMessage[],
  normalizedBotAppId: string,
): UnmentionedThreadHistoryMessage[] {
  return threadMessages.map((message) => {
    const isBot = isBotAuthoredGraphMessage(message, normalizedBotAppId);
    const isHuman = isHumanAuthoredGraphMessage(message);
    return {
      id: message.id,
      authorUserId: isHuman
        ? message.authorUserId
        : isBot
          ? normalizedBotAppId
          : null,
      isBot,
      mentionsBot: message.mentions.some((mention) =>
        isBotGraphMention(mention, normalizedBotAppId),
      ),
      mentionsSomebodyElse: message.mentions.some(
        (mention) =>
          !isBotGraphMention(mention, normalizedBotAppId) &&
          (Boolean(mention.applicationId) ||
            (Boolean(mention.userId) &&
              mention.userId !== message.authorUserId)),
      ),
      text: message.text,
      mentions: message.mentions
        .filter((mention) => Boolean(mention.name))
        .map((mention) => ({
          token: `@${mention.name!}`,
          userId: mention.userId ?? mention.applicationId ?? null,
          isBot: isBotGraphMention(mention, normalizedBotAppId),
        })),
    };
  });
}

export async function shouldRouteUnmentionedTeamsThreadReplyToAgent(params: {
  activity: TeamsActivity;
  metadata: TeamsActivityCommunicationMetadata;
  mappedUserId: string | null;
  botAppId: string | null;
  fetchThreadMessages: () => Promise<TeamsGraphMessage[] | null>;
}): Promise<boolean> {
  const { activity, metadata } = params;

  if (!isTeamsMessageActivity(activity)) {
    return false;
  }

  if (isTeamsPersonalConversation(activity) || isTeamsBotMentioned(activity)) {
    return false;
  }

  const threadId = metadata.communicationThreadId;
  const messageId = metadata.communicationMessageId;

  if (!threadId || !messageId || threadId === messageId) {
    return false;
  }

  const normalizedBotAppId = normalizeTeamsAppIdentifier(params.botAppId);
  const senderAadObjectId = activity.from?.aadObjectId?.trim();

  if (!normalizedBotAppId || !senderAadObjectId || !params.mappedUserId) {
    return false;
  }

  if (teamsActivityMentionsUserOtherThanBot(activity)) {
    return false;
  }

  const ownedThreadRun = await findLatestTeamsThreadTaskRun({
    conversationId: metadata.communicationChannelId,
    threadId,
  });
  const automationReportRun = await findTaskBackedTeamsAutomationReportRun({
    conversationId: metadata.communicationChannelId,
    threadId,
  });
  const taskBackedThreadRun = ownedThreadRun ?? automationReportRun;

  if (!taskBackedThreadRun) {
    return false;
  }

  const threadMessages = await params.fetchThreadMessages();

  if (!threadMessages || threadMessages.length === 0) {
    return false;
  }

  if (!Number.isFinite(Number(messageId))) {
    return false;
  }

  const isThreadRootAuthor = threadMessages.some(
    (message) =>
      message.id === threadId &&
      isHumanAuthoredGraphMessage(message) &&
      message.authorUserId === senderAadObjectId,
  );

  const decision = await resolveUnmentionedThreadReplyRouting({
    eventMessageId: messageId,
    eventText: activity.text ?? '',
    eventMentions: getTeamsActivityMentions(activity).map((mention) => ({
      token: mention.text,
      userId: mention.mentionedId ?? null,
      isBot: mention.isRecipient,
    })),
    senderUserId: senderAadObjectId,
    isThreadTaskOwner:
      Boolean(taskBackedThreadRun.userId) &&
      taskBackedThreadRun.userId === params.mappedUserId,
    isThreadRootAuthor,
    isAutomationReportThread: Boolean(automationReportRun),
    threadMessages: toSharedHistoryMessages(threadMessages, normalizedBotAppId),
    compareMessageIds: compareNumericMessageIds,
  });

  return decision.shouldRoute;
}
