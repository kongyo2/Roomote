export const AGENT_DISPLAY_NAME = 'Agent';

export const prActions = ['create', 'draft', 'push'] as const;

export type PrAction = (typeof prActions)[number];

export const DEFAULT_PR_ACTION: PrAction = 'draft';

export const DEFAULT_MARK_ROOMOTE_PR_READY_AFTER_CLEAN_REVIEW = false;

export function normalizePrAction(value: unknown): PrAction {
  return prActions.includes(value as PrAction)
    ? (value as PrAction)
    : DEFAULT_PR_ACTION;
}

export interface PrReviewSettings {
  backgroundAgentManaged?: boolean;
  enabled?: boolean;
  environmentScope?: 'all' | 'specific';
  environmentIds?: string[];
  authorReviewMode?: 'all' | 'specific' | 'none';
  excludedAuthors?: string;
  reviewAllPullRequestAuthors?: boolean;
  reviewOnCommit?: boolean;
  reviewDraftPrs?: boolean;
  publishGithubCheck?: boolean;
  approvePr?: boolean;
  relayReviewResultsToTask?: boolean;
  relayEligibleCreatorIds?: string[];
}

export const DEFAULT_PR_REVIEW_SETTINGS = {
  backgroundAgentManaged: true,
  enabled: false,
  environmentScope: 'all',
  authorReviewMode: 'all',
  reviewAllPullRequestAuthors: false,
  reviewOnCommit: true,
  reviewDraftPrs: true,
  publishGithubCheck: false,
  approvePr: true,
  relayReviewResultsToTask: false,
  relayEligibleCreatorIds: [],
} satisfies PrReviewSettings;

export const repositoryScopes = ['all', 'specific'] as const;

export type RepositoryScope = (typeof repositoryScopes)[number];
