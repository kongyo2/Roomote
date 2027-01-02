import { evaluateTypeSafeJudgments } from '@roomote/cloud-agents/server/typesafe-judgment';
import { REPLY_ADDRESSEE_QUESTION } from '@roomote/cloud-agents/server/judgment-questions';

export type UnmentionedThreadMention = {
  token: string;
  userId?: string | null;
  isBot: boolean;
};

export type UnmentionedThreadHistoryMessage = {
  id: string;
  authorUserId: string | null | undefined;
  isBot: boolean;
  mentionsBot: boolean;
  mentionsSomebodyElse: boolean;
  text?: string;
  mentions?: UnmentionedThreadMention[];
};

type UnmentionedThreadReplyEvaluation = {
  shouldRoute: boolean;
  interjectionDetected: boolean;
  routedByJudgmentModel?: boolean;
};

type UnmentionedThreadReplyEvaluationOptions = {
  includeOtherHumanAuthorsInOpenConversation?: boolean;
};

type CompareMessageIds = (left: string, right: string) => number;

export function compareNumericMessageIds(left: string, right: string): number {
  const leftValue = Number(left);
  const rightValue = Number(right);
  if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) {
    return left.localeCompare(right);
  }
  if (leftValue === rightValue) return 0;
  return leftValue < rightValue ? -1 : 1;
}

export function compareBigIntMessageIds(left: string, right: string): number {
  try {
    const leftId = BigInt(left);
    const rightId = BigInt(right);
    if (leftId === rightId) return 0;
    return leftId < rightId ? -1 : 1;
  } catch {
    return left.localeCompare(right);
  }
}

export function evaluateUnmentionedThreadReplyRouting(
  input: {
    eventMessageId: string;
    senderUserId: string;
    isThreadTaskOwner: boolean;
    isThreadRootAuthor: boolean;
    isAutomationReportThread?: boolean;
    isOpenConversationThread?: boolean;
    allowPeerConversationMessages?: boolean;
    threadMessages: UnmentionedThreadHistoryMessage[];
    compareMessageIds: CompareMessageIds;
  },
  options: UnmentionedThreadReplyEvaluationOptions = {},
): UnmentionedThreadReplyEvaluation {
  const {
    eventMessageId,
    senderUserId,
    isThreadTaskOwner,
    isThreadRootAuthor,
    isAutomationReportThread = false,
    isOpenConversationThread = false,
    allowPeerConversationMessages = false,
    threadMessages,
    compareMessageIds,
  } = input;

  if (threadMessages.length === 0) {
    return { shouldRoute: false, interjectionDetected: false };
  }

  const hasMentionedBotEarlierInThread = threadMessages.some((message) => {
    return (
      compareMessageIds(message.id, eventMessageId) < 0 &&
      !message.isBot &&
      message.authorUserId === senderUserId &&
      message.mentionsBot
    );
  });

  if (
    !isThreadTaskOwner &&
    !isThreadRootAuthor &&
    !hasMentionedBotEarlierInThread &&
    !isAutomationReportThread &&
    !isOpenConversationThread
  ) {
    return { shouldRoute: false, interjectionDetected: false };
  }

  let latestBotMessageId: string | null = null;
  for (const message of threadMessages) {
    if (!message.isBot) continue;
    if (compareMessageIds(message.id, eventMessageId) >= 0) continue;
    if (
      latestBotMessageId === null ||
      compareMessageIds(message.id, latestBotMessageId) > 0
    ) {
      latestBotMessageId = message.id;
    }
  }

  for (const message of threadMessages) {
    if (compareMessageIds(message.id, eventMessageId) >= 0) {
      continue;
    }
    if (
      latestBotMessageId !== null &&
      compareMessageIds(message.id, latestBotMessageId) <= 0
    ) {
      continue;
    }

    if (message.isBot || !message.authorUserId) {
      continue;
    }

    const isMessageFromSomebodyElse =
      (!isOpenConversationThread ||
        options.includeOtherHumanAuthorsInOpenConversation === true) &&
      message.authorUserId !== senderUserId;
    if (
      isMessageFromSomebodyElse ||
      (message.mentionsSomebodyElse && !allowPeerConversationMessages)
    ) {
      return { shouldRoute: false, interjectionDetected: true };
    }
  }

  return { shouldRoute: true, interjectionDetected: false };
}

const JUDGMENT_MAX_THREAD_MESSAGES = 20;
const JUDGMENT_MAX_MESSAGE_LENGTH = 1_500;
const JUDGMENT_MAX_REPLY_LENGTH = 4_000;

const JUDGMENT_ROUTE_TO_ROOMOTE_MIN = 0.5;

function truncateForJudgment(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

const UNRESOLVED_MENTION_PATTERN =
  /<@[!&]?[A-Z0-9]+(?:\|[^>]*)?>|<!subteam\^[^>]+>/giu;

function rewriteMentions(
  text: string,
  mentions: UnmentionedThreadMention[] | undefined,
  labelFor: (mention: UnmentionedThreadMention) => string,
): string {
  let rewritten = text;
  const ordered = [...(mentions ?? [])]
    .filter((mention) => mention.token.length > 0)
    .sort((left, right) => right.token.length - left.token.length);
  for (const mention of ordered) {
    rewritten = rewritten.split(mention.token).join(labelFor(mention));
  }
  return rewritten.replace(UNRESOLVED_MENTION_PATTERN, '@someone else');
}

function buildReplyAddresseeState(params: {
  eventMessageId: string;
  senderUserId: string;
  eventText: string;
  eventMentions?: UnmentionedThreadMention[];
  eventMentionsSomebodyElse?: boolean;
  threadMessages: UnmentionedThreadHistoryMessage[];
  compareMessageIds: CompareMessageIds;
}) {
  const earlierMessages = params.threadMessages
    .filter(
      (message) =>
        params.compareMessageIds(message.id, params.eventMessageId) < 0,
    )
    .sort((left, right) => params.compareMessageIds(left.id, right.id))
    .slice(-JUDGMENT_MAX_THREAD_MESSAGES);

  const participantLabels = new Map<string, string>();
  const participantLabel = (userId: string): string => {
    let label = participantLabels.get(userId);
    if (!label) {
      label = `participant ${participantLabels.size + 1}`;
      participantLabels.set(userId, label);
    }
    return label;
  };
  const authorLabel = (message: UnmentionedThreadHistoryMessage): string => {
    if (message.isBot) return 'Roomote';
    if (!message.authorUserId) return 'other app';
    if (message.authorUserId === params.senderUserId) return 'reply author';
    return participantLabel(message.authorUserId);
  };
  const mentionLabel = (mention: UnmentionedThreadMention): string => {
    if (mention.isBot) return '@Roomote';
    if (!mention.userId) return '@someone else';
    if (mention.userId === params.senderUserId) return '@reply author';
    return `@${participantLabel(mention.userId)}`;
  };

  const authors = earlierMessages.map(authorLabel);
  const eventMentions = params.eventMentions ?? [];

  return {
    thread: {
      messages: earlierMessages.map((message, index) => ({
        author: authors[index]!,
        text: truncateForJudgment(
          rewriteMentions(
            message.text?.trim() ?? '',
            message.mentions,
            mentionLabel,
          ),
          JUDGMENT_MAX_MESSAGE_LENGTH,
        ),
        mentionsRoomote: message.mentionsBot,
        mentionsSomebodyElse: message.mentionsSomebodyElse,
      })),
    },
    reply: {
      author: 'reply author',
      text: truncateForJudgment(
        rewriteMentions(params.eventText.trim(), eventMentions, mentionLabel),
        JUDGMENT_MAX_REPLY_LENGTH,
      ),
      mentionsRoomote: eventMentions.some((mention) => mention.isBot),
      mentionsSomebodyElse:
        params.eventMentionsSomebodyElse ??
        eventMentions.some(
          (mention) => !mention.isBot && mention.userId !== params.senderUserId,
        ),
    },
  };
}

type AddresseeChoice = 'roomote' | 'participant' | 'unclear';

type UnmentionedReplyJudgment =
  | { kind: 'unconfigured' }
  | { kind: 'decision'; shouldRoute: boolean }
  | { kind: 'failed' };

function isUnitInterval(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function isValidAddresseeAnswer(value: unknown): value is {
  type: 'choice';
  choice: AddresseeChoice;
  probabilities: Record<AddresseeChoice, number>;
  confidence: number;
} {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const answer = value as Record<string, unknown>;
  const probabilities = answer.probabilities;
  if (
    answer.type !== 'choice' ||
    !['roomote', 'participant', 'unclear'].includes(answer.choice as string) ||
    !isUnitInterval(answer.confidence) ||
    typeof probabilities !== 'object' ||
    probabilities === null ||
    Array.isArray(probabilities)
  ) {
    return false;
  }

  const probabilityRecord = probabilities as Record<string, unknown>;
  const choices: AddresseeChoice[] = ['roomote', 'participant', 'unclear'];
  if (
    Object.keys(probabilityRecord).length !== choices.length ||
    !choices.every((choice) => isUnitInterval(probabilityRecord[choice]))
  ) {
    return false;
  }

  const total = choices.reduce(
    (sum, choice) => sum + (probabilityRecord[choice] as number),
    0,
  );
  return Math.abs(total - 1) <= PROBABILITY_SUM_TOLERANCE;
}

const PROBABILITY_SUM_TOLERANCE = 0.05;

function normalizeProbabilities(
  probabilities: Record<AddresseeChoice, number>,
): Record<AddresseeChoice, number> {
  const total =
    probabilities.roomote + probabilities.participant + probabilities.unclear;
  return {
    roomote: probabilities.roomote / total,
    participant: probabilities.participant / total,
    unclear: probabilities.unclear / total,
  };
}

function likeliestAddressee(
  probabilities: Record<AddresseeChoice, number>,
): AddresseeChoice | null {
  const ranked = (['roomote', 'participant', 'unclear'] as const)
    .map((choice) => ({ choice, probability: probabilities[choice] }))
    .sort((left, right) => right.probability - left.probability);
  return ranked[0]!.probability > ranked[1]!.probability
    ? ranked[0]!.choice
    : null;
}

async function judgeUnmentionedReplyAddressee(
  params: Parameters<typeof buildReplyAddresseeState>[0],
): Promise<UnmentionedReplyJudgment> {
  try {
    const answers = await evaluateTypeSafeJudgments({
      decision: 'unmentioned-thread-reply',
      state: buildReplyAddresseeState(params),
      questions: {
        addressee: REPLY_ADDRESSEE_QUESTION,
      },
    });

    if (answers === null) {
      return { kind: 'unconfigured' };
    }

    if (!isValidAddresseeAnswer(answers.addressee)) {
      console.warn(
        '[UnmentionedThreadReply] Judgment model returned an invalid addressee answer, keeping the explicit-mention requirement',
      );
      return { kind: 'failed' };
    }

    const probabilities = normalizeProbabilities(
      answers.addressee.probabilities,
    );
    const shouldRoute =
      likeliestAddressee(probabilities) === 'roomote' &&
      probabilities.roomote > JUDGMENT_ROUTE_TO_ROOMOTE_MIN;

    console.info(
      `[UnmentionedThreadReply] Judged reply ${params.eventMessageId}: addressee=${answers.addressee.choice} roomote=${probabilities.roomote.toFixed(2)} participant=${probabilities.participant.toFixed(2)} unclear=${probabilities.unclear.toFixed(2)} route=${shouldRoute}`,
    );

    return { kind: 'decision', shouldRoute };
  } catch (error) {
    console.warn(
      `[UnmentionedThreadReply] Judgment model failed, keeping the explicit-mention requirement: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { kind: 'failed' };
  }
}

function hasAnotherHumanInConversation(input: {
  senderUserId: string;
  eventMentionsSomebodyElse?: boolean;
  threadMessages: UnmentionedThreadHistoryMessage[];
}): boolean {
  return (
    input.eventMentionsSomebodyElse === true ||
    input.threadMessages.some(
      (message) =>
        message.mentionsSomebodyElse ||
        (!message.isBot &&
          Boolean(message.authorUserId) &&
          message.authorUserId !== input.senderUserId),
    )
  );
}

export async function resolveUnmentionedThreadReplyRouting(
  input: Parameters<typeof evaluateUnmentionedThreadReplyRouting>[0] & {
    eventText: string;
    eventMentions?: UnmentionedThreadMention[];
    eventMentionsSomebodyElse?: boolean;
    conservativePeerConversationFallback?: boolean;
  },
): Promise<UnmentionedThreadReplyEvaluation> {
  const {
    eventText,
    eventMentions,
    eventMentionsSomebodyElse,
    conservativePeerConversationFallback = false,
    ...routingInput
  } = input;
  const decision = evaluateUnmentionedThreadReplyRouting(routingInput);

  if (!decision.shouldRoute && !decision.interjectionDetected) {
    return decision;
  }

  if (
    decision.shouldRoute &&
    !decision.interjectionDetected &&
    !hasAnotherHumanInConversation(input)
  ) {
    return decision;
  }

  const judgment = await judgeUnmentionedReplyAddressee({
    eventMessageId: routingInput.eventMessageId,
    senderUserId: routingInput.senderUserId,
    eventText,
    eventMentions,
    eventMentionsSomebodyElse,
    threadMessages: routingInput.threadMessages,
    compareMessageIds: routingInput.compareMessageIds,
  });

  if (judgment.kind === 'unconfigured') {
    if (conservativePeerConversationFallback) {
      if (eventMentionsSomebodyElse) {
        return { shouldRoute: false, interjectionDetected: true };
      }

      return evaluateUnmentionedThreadReplyRouting(
        { ...routingInput, allowPeerConversationMessages: false },
        { includeOtherHumanAuthorsInOpenConversation: true },
      );
    }

    return decision;
  }

  if (judgment.kind === 'decision' && judgment.shouldRoute) {
    return {
      shouldRoute: true,
      interjectionDetected: false,
      routedByJudgmentModel: true,
    };
  }

  if (decision.interjectionDetected) {
    return decision;
  }

  return { shouldRoute: false, interjectionDetected: false };
}
