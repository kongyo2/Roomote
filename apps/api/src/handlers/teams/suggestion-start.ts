import {
  and,
  asc,
  claimWorkItem,
  db,
  eq,
  inArray,
  isNotNull,
  sql,
  trackedMessages,
  workItems,
} from '@roomote/db/server';
import {
  ALL_REPOSITORIES,
  FAST_EXECUTION,
  MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE,
} from '@roomote/types';

import { apiLogger } from '../../logging.js';
import type { FastAgentStartResult } from '../fast-agent-entry.js';
import { launchClaimedSuggestedTask } from '../tasks/suggestion-launch.js';
import {
  resolveSuggestedTaskLaunchTarget,
  type SuggestedTaskLaunchTarget,
} from '../tasks/suggestion-launch-target.js';
import { claimCurrentThreadSuggestionByMessage } from '../tasks/current-thread-suggestion-reaction.js';
import { stripTeamsMessageIdSuffix } from './find-active-teams-run.js';

const TEAMS_SUGGESTION_START_PATTERN =
  /^(?:start\s+)?idea\s+#?(\d{1,2})\s*[.!]?$/i;

export function parseTeamsSuggestionStartText(text: string): number | null {
  const match = TEAMS_SUGGESTION_START_PATTERN.exec(text.trim());

  if (!match) {
    return null;
  }

  const ideaNumber = Number(match[1]);

  return Number.isInteger(ideaNumber) && ideaNumber >= 1 ? ideaNumber : null;
}

export type ClaimedTeamsSuggestion = {
  id: string;
  title: string;
  brief: string | null;
  investigationContext: string | null;
  targetRepositoryFullName: string | null;
  targetEnvironmentId?: string | null;
  usesRouterLaunch?: boolean;
  launchTarget?: string;
  sourceTaskId?: string | null;
  originSessionId?: unknown;
  launchClaimedAt: Date;
};

type TeamsSuggestionStartResolution =
  | { outcome: 'no_cards' }
  | { outcome: 'not_found'; ideaCount: number }
  | { outcome: 'already_started'; title: string }
  | { outcome: 'claimed'; suggestion: ClaimedTeamsSuggestion };

export async function resolveAndClaimTeamsSuggestionStart(input: {
  conversationId: string;
  threadId?: string;
  ideaNumber: number;
}): Promise<TeamsSuggestionStartResolution> {
  const conversationBase = stripTeamsMessageIdSuffix(input.conversationId);

  const cards = await db
    .select({
      workItemId: trackedMessages.workItemId,
      messageTs: trackedMessages.messageTs,
      threadTs: trackedMessages.threadTs,
      createdAt: trackedMessages.createdAt,
      metadata: trackedMessages.metadata,
    })
    .from(trackedMessages)
    .where(
      and(
        eq(trackedMessages.surface, 'teams'),
        eq(trackedMessages.kind, 'suggestion_card'),
        sql`split_part(${trackedMessages.channelId}, ';messageid=', 1) = ${conversationBase}`,
        sql`${trackedMessages.metadata} ->> 'suggestionGroupKey' IS NULL`,
        isNotNull(trackedMessages.workItemId),
      ),
    );

  const inputThreadId =
    input.threadId ?? input.conversationId.split(';messageid=')[1] ?? null;
  const matchingThreadCards = inputThreadId
    ? cards.filter((card) => card.threadTs === inputThreadId)
    : [];
  const scopedCards = inputThreadId ? matchingThreadCards : cards;

  if (scopedCards.length === 0) {
    return { outcome: 'no_cards' };
  }

  const groups = new Map<string, { createdAt: Date; cards: typeof cards }>();

  for (const card of scopedCards) {
    if (!card.workItemId || !card.messageTs) {
      continue;
    }

    const suffix = `:${card.workItemId}`;
    const groupKey = card.messageTs.endsWith(suffix)
      ? card.messageTs.slice(0, -suffix.length)
      : card.messageTs;
    const group = groups.get(groupKey);

    if (group) {
      group.cards.push(card);

      if (card.createdAt > group.createdAt) {
        group.createdAt = card.createdAt;
      }
    } else {
      groups.set(groupKey, {
        createdAt: card.createdAt,
        cards: [card],
      });
    }
  }

  const latestGroup = [...groups.values()].reduce((latest, group) =>
    group.createdAt > latest.createdAt ? group : latest,
  );

  const items = await db
    .select({ id: workItems.id, title: workItems.title })
    .from(workItems)
    .where(
      inArray(
        workItems.id,
        latestGroup.cards.map((card) => card.workItemId!),
      ),
    )
    .orderBy(asc(workItems.sortOrder), asc(workItems.createdAt));

  const target = items[input.ideaNumber - 1];

  if (!target) {
    return { outcome: 'not_found', ideaCount: items.length };
  }

  const claimed = await claimWorkItem(db, { id: target.id });

  if (!claimed) {
    return { outcome: 'already_started', title: target.title };
  }

  return {
    outcome: 'claimed',
    suggestion: {
      id: claimed.id,
      title: claimed.title,
      brief: claimed.brief,
      investigationContext: claimed.investigationContext,
      targetRepositoryFullName: claimed.targetRepositoryFullName,
      targetEnvironmentId: claimed.targetEnvironmentId,
      sourceTaskId: claimed.sourceTaskId,
      originSessionId: latestGroup.cards.find(
        (card) => card.workItemId === target.id,
      )?.metadata?.originSessionId,
      launchClaimedAt: claimed.launchClaimedAt,
    },
  };
}

export async function resolveAndClaimTeamsSuggestionReaction(input: {
  conversationId: string;
  messageId: string;
}): Promise<TeamsSuggestionStartResolution> {
  const claim = await claimCurrentThreadSuggestionByMessage({
    surface: 'teams',
    channelId: input.conversationId,
    messageId: input.messageId,
  });

  if (claim.outcome === 'no_card') {
    return { outcome: 'no_cards' };
  }
  if (claim.outcome === 'already_started') {
    return { outcome: 'already_started', title: 'That idea' };
  }
  return { outcome: 'claimed', suggestion: claim.suggestion };
}

function buildTeamsSuggestionTaskPromptText(
  suggestion: ClaimedTeamsSuggestion,
): string {
  return [
    suggestion.title,
    '',
    suggestion.brief ?? '',
    ...(suggestion.targetRepositoryFullName &&
    suggestion.targetRepositoryFullName !== ALL_REPOSITORIES &&
    suggestion.targetRepositoryFullName !== FAST_EXECUTION
      ? ['', `Target repository: ${suggestion.targetRepositoryFullName}`]
      : []),
    ...(suggestion.targetEnvironmentId
      ? ['', `Target environment: ${suggestion.targetEnvironmentId}`]
      : []),
    ...(suggestion.investigationContext
      ? ['', `Context: ${suggestion.investigationContext}`]
      : []),
  ].join('\n');
}

type TeamsSuggestionLaunchOutcome = {
  status: 'started';
  launchResult: { id: number; taskId: string };
};

type LaunchClaimedTeamsSuggestionResult =
  | { result: 'started'; runId: number | null }
  | { result: 'replied_inline' }
  | { result: 'rejected' }
  | { result: 'already_started' }
  | { result: 'launch_failed' };

export async function launchClaimedTeamsSuggestion(params: {
  suggestion: ClaimedTeamsSuggestion;
  launchTask: (
    promptText: string,
    target: SuggestedTaskLaunchTarget,
  ) => Promise<TeamsSuggestionLaunchOutcome>;
  launchFast?: (promptText: string) => Promise<FastAgentStartResult>;
  postMessage: (text: string) => Promise<void>;
}): Promise<LaunchClaimedTeamsSuggestionResult> {
  const { suggestion } = params;
  const target = resolveSuggestedTaskLaunchTarget(suggestion);
  const usesFastTurn = target.kind === 'fast' || target.kind === 'router';
  const launchResult = await launchClaimedSuggestedTask({
    suggestion,
    policy: {
      fastEligible: usesFastTurn,
      userDefaultEnabled: usesFastTurn,
      fastAvailable: Boolean(params.launchFast),
      requiredMode: usesFastTurn ? ('fast' as const) : ('coding' as const),
    },
    launch: async (mode) => {
      const promptText = buildTeamsSuggestionTaskPromptText(suggestion);
      if (mode === 'fast') {
        const fastStart = (await params.launchFast?.(promptText)) ?? {
          accepted: false as const,
          reason: "Roomote couldn't start a conversation right now.",
        };
        return fastStart.accepted
          ? {
              accepted: true,
              runId: null,
              taskId: null,
              abort: fastStart.abort,
            }
          : fastStart;
      }
      const launch = await params.launchTask(promptText, target);
      return {
        accepted: true,
        runId: launch.launchResult.id,
        taskId: launch.launchResult.taskId,
      };
    },
  });

  if (launchResult.status === 'started') {
    return { result: 'started', runId: launchResult.runId };
  }
  if (launchResult.status === 'rejected') {
    if (launchResult.reason) {
      await params.postMessage(
        `Could not start "${suggestion.title}" — ${launchResult.reason}`,
      );
      return { result: 'rejected' };
    }
    return { result: 'replied_inline' };
  }
  if (
    launchResult.status === 'finalize_lost' ||
    launchResult.status === 'finalize_failed'
  ) {
    apiLogger.warn(
      `[teams] failed to finalize work item ${suggestion.id}; task ${launchResult.taskId ?? 'null'} (run ${launchResult.runId ?? 'null'}) — ${launchResult.cancelNote}`,
    );
    await params.postMessage(
      `"${suggestion.title}" was already started elsewhere — this duplicate launch was canceled.`,
    );
    return { result: 'already_started' };
  }

  apiLogger.warn(
    `[teams] Failed to launch suggestion ${suggestion.id}: ${launchResult.error instanceof Error ? launchResult.error.message : String(launchResult.error)}`,
  );
  await params.postMessage(
    launchResult.readOnly
      ? MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE
      : `Could not start "${suggestion.title}" — try describing the task in a message instead.`,
  );
  return { result: 'launch_failed' };
}
