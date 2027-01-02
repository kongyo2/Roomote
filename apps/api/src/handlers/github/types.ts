import { components } from '@octokit/openapi-webhooks-types';

type Schemas = components['schemas'];

export type WebhookInstallation = Schemas['simple-installation'];

export type WebhookUser = Schemas['simple-user'];

export type WebhookRepository = Schemas['repository-webhooks'];

export type WebhookPullRequestOpened = Pick<
  Schemas['webhook-pull-request-opened'],
  'installation' | 'repository' | 'sender'
> & { pull_request: PullRequest };

export type WebhookPullRequestReopened = Pick<
  Schemas['webhook-pull-request-reopened'],
  'installation' | 'repository' | 'pull_request' | 'sender'
>;

export type WebhookPullRequestSynchronize = Pick<
  Schemas['webhook-pull-request-synchronize'],
  'installation' | 'repository' | 'pull_request' | 'sender'
>;

export type WebhookPullRequestReadyForReview = Pick<
  Schemas['webhook-pull-request-ready-for-review'],
  'installation' | 'repository' | 'pull_request' | 'sender'
>;

export type WebhookPullRequestClosed = Pick<
  Schemas['webhook-pull-request-closed'],
  'installation' | 'repository' | 'pull_request' | 'sender'
>;

export type PullRequest =
  | Schemas['webhook-pull-request-opened']['pull_request']
  | Schemas['webhook-pull-request-reopened']['pull_request']
  | Schemas['webhook-pull-request-synchronize']['pull_request']
  | Schemas['webhook-pull-request-review-submitted']['pull_request'];

export type WebhookIssueCommentCreated =
  Schemas['webhook-issue-comment-created'];

export type WebhookIssueCommentEdited = Schemas['webhook-issue-comment-edited'];

export type WebhookPullRequestCommentCreated =
  Schemas['webhook-pull-request-review-comment-created'];

export type WebhookPullRequestReviewSubmitted =
  Schemas['webhook-pull-request-review-submitted'];

export type WebhookCheckRunCompleted = Schemas['webhook-check-run-completed'];

export type WebhookCheckRunRerequested =
  Schemas['webhook-check-run-rerequested'];

export type WebhookTaskProperties = {
  userId: string | null | undefined;
  githubLogin: string | null | undefined;
  githubUserId: number | null | undefined;
};

export type WebhookInstallationCreated =
  Schemas['webhook-installation-created'];
