import { PR_REVIEW_ACTION_LABELS, type SlackBlock } from '@roomote/types';

export const PR_REVIEW_ACTION_YES_ACTION_ID = 'pr_review_action_yes';
export const PR_REVIEW_ACTION_AUTO_ACTION_ID = 'pr_review_action_auto';
export const PR_REVIEW_ACTION_DISMISS_ACTION_ID = 'pr_review_action_dismiss';

export function parseSlackPrReviewActionButtonValue(
  value: string | null | undefined,
): { nonce: string } | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as { nonce?: unknown };

    if (typeof parsed.nonce === 'string' && parsed.nonce.length > 0) {
      return { nonce: parsed.nonce };
    }
  } catch {
    // Fall through to null for malformed values.
  }

  return null;
}

export function buildSlackPrReviewActionBlocks(params: {
  text: string;
  nonce: string;
}): SlackBlock[] {
  const value = JSON.stringify({ nonce: params.nonce });

  return [
    {
      type: 'markdown',
      text: params.text,
    },
    {
      type: 'actions',
      block_id: 'pr_review_action',
      elements: [
        {
          type: 'button',
          action_id: PR_REVIEW_ACTION_YES_ACTION_ID,
          text: {
            type: 'plain_text',
            text: PR_REVIEW_ACTION_LABELS.yes,
            emoji: true,
          },
          value,
        },
        {
          type: 'button',
          action_id: PR_REVIEW_ACTION_AUTO_ACTION_ID,
          text: {
            type: 'plain_text',
            text: PR_REVIEW_ACTION_LABELS.auto,
            emoji: true,
          },
          value,
        },
        {
          type: 'button',
          action_id: PR_REVIEW_ACTION_DISMISS_ACTION_ID,
          text: {
            type: 'plain_text',
            text: PR_REVIEW_ACTION_LABELS.dismiss,
            emoji: true,
          },
          value,
        },
      ],
    },
  ] as SlackBlock[];
}

const QUESTION_BLOCK_ID = 'pr_review_action_question';
const ACTIONS_BLOCK_ID = 'pr_review_action';

export function buildResolvedSlackPrReviewMessageBlocks(
  originalBlocks: unknown[] | undefined | null,
  resolution?: string,
): unknown[] {
  const kept = (originalBlocks ?? []).filter((block) => {
    const blockId = (block as { block_id?: unknown }).block_id;

    return blockId !== QUESTION_BLOCK_ID && blockId !== ACTIONS_BLOCK_ID;
  });
  if (!resolution) return kept;

  const resolutionBlock = {
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `_${resolution}_` }],
  };

  if (!originalBlocks || originalBlocks.length === 0) {
    return [resolutionBlock];
  }

  const actionsIndex = originalBlocks.findIndex(
    (block) => (block as { block_id?: unknown }).block_id === ACTIONS_BLOCK_ID,
  );
  const removedBeforeActions = originalBlocks
    .slice(0, actionsIndex < 0 ? 0 : actionsIndex)
    .filter(
      (block) =>
        (block as { block_id?: unknown }).block_id === QUESTION_BLOCK_ID,
    ).length;
  const insertAt =
    actionsIndex < 0 ? kept.length : actionsIndex - removedBeforeActions;

  return [...kept.slice(0, insertAt), resolutionBlock, ...kept.slice(insertAt)];
}
