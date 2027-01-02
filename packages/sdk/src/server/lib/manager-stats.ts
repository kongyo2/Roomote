import * as GitHub from '@roomote/github';
import {
  formatExternalActorLabel,
  formatAutomationLabel,
  normalizeExternalActorId,
  type SourceControlProvider,
  type ManagerStatsFrequency,
} from '@roomote/types';

import {
  db,
  repositories,
  taskPullRequests,
  tasks,
  users,
  eq,
  gte,
} from '@roomote/db/server';

import {
  listMergedSourceControlPullRequestsForRepository,
  listOpenSourceControlPullRequestsForRepository,
  type SourceControlPullRequestSummary,
} from './pull-requests/source-control-pull-request-reads';
import type { RepositoryRow } from './pull-requests/source-control-pull-request-shared';

const LOG_PREFIX = '[managerStats]';

const SOURCE_CONTROL_ANALYTICS_LIST_LIMIT = 200;

type TaskInitiatorRow = {
  initiatorKind: 'user' | 'automation';
  initiatorUserId: string | null;
  initiatorAutomation: string | null;
  actorExternalId: string | null;
  actorDisplayName: string | null;
  userName: string | null;
  userEmail: string | null;
};

function getInitiatorLabel(row: TaskInitiatorRow): string {
  if (row.initiatorKind === 'automation') {
    return row.initiatorAutomation
      ? formatAutomationLabel(row.initiatorAutomation, {
          actorDisplayName: row.actorDisplayName,
        })
      : 'automation';
  }

  return (
    row.userName ??
    row.userEmail ??
    formatExternalActorLabel(row) ??
    'Unknown user'
  );
}

export type PullRequestClassification = 'authored' | 'reviewed';

export type PullRequestMetadata = {
  canonicalTaskId: string;
  userLabel: string;
  initiatorKind: TaskInitiatorRow['initiatorKind'];
  classification: PullRequestClassification;
};

type PullRequestMetadataRow = TaskInitiatorRow & {
  taskId: string;
  sourceControlProvider: SourceControlProvider;
  repository: string | null;
  prNumber: number | null;
  workflow: string | null;
};

export type ManagerStatsDigest = {
  activeUsers: number;
  roomotePullRequests: number;
  authoredPullRequests: number;
  reviewedPullRequests: number;
  totalPullRequests: number;
  roomotePullRequestPercentage: number;
  mergedRoomotePullRequests: number;
  mergedRoomotePullRequestPercentage: number;
  additions: number;
  deletions: number;
  locScope: 'all' | 'github_only';
  mostActiveRepo: {
    fullName: string;
    pullRequestCount: number;
  } | null;
  topUsers: Array<{
    label: string;
    pullRequestCount: number;
  }>;
  dailyPullRequestActivity: Array<{
    label: string;
    createdPullRequests: number;
    mergedPullRequests: number;
  }>;
};

function getPullRequestKey(
  provider: SourceControlProvider,
  repoFullName: string,
  prNumber: number,
) {
  return `${provider}:${repoFullName.toLowerCase()}#${prNumber}`;
}

function classifyWorkflow(workflow: string | null): PullRequestClassification {
  return workflow === 'pr_review' ? 'reviewed' : 'authored';
}

function isRoomoteGitHubPullRequestAuthor(login: string | null) {
  if (!login) {
    return false;
  }

  const normalizedLogin = login.trim().toLowerCase();

  return GitHub.Schemas.isRoomoteGitHubLogin(normalizedLogin);
}

export function buildRoomotePullRequestMetadata(
  rows: PullRequestMetadataRow[],
): Map<string, PullRequestMetadata> {
  const metadataByKey = new Map<string, PullRequestMetadata>();

  for (const row of rows) {
    if (!row.repository || row.prNumber === null) {
      continue;
    }

    const key = getPullRequestKey(
      row.sourceControlProvider,
      row.repository,
      row.prNumber,
    );
    const classification = classifyWorkflow(row.workflow);
    const existing = metadataByKey.get(key);

    if (existing) {
      if (
        existing.classification === 'authored' ||
        classification === 'reviewed'
      ) {
        continue;
      }
    }

    metadataByKey.set(key, {
      canonicalTaskId: row.taskId,
      userLabel: getInitiatorLabel(row),
      initiatorKind: row.initiatorKind,
      classification,
    });
  }

  return metadataByKey;
}

async function getRoomotePullRequestMetadataByKey() {
  const results = await db
    .select({
      taskId: taskPullRequests.taskId,
      sourceControlProvider: taskPullRequests.sourceControlProvider,
      repository: taskPullRequests.repository,
      prNumber: taskPullRequests.prNumber,
      workflow: tasks.workflow,
      initiatorKind: tasks.initiatorKind,
      initiatorUserId: tasks.initiatorUserId,
      initiatorAutomation: tasks.initiatorAutomation,
      actorExternalId: tasks.actorExternalId,
      actorDisplayName: tasks.actorDisplayName,
      userName: users.name,
      userEmail: users.email,
    })
    .from(taskPullRequests)
    .innerJoin(tasks, eq(tasks.id, taskPullRequests.taskId))
    .leftJoin(users, eq(users.id, tasks.initiatorUserId));

  return buildRoomotePullRequestMetadata(results);
}

async function getAnalyticsRepositories(): Promise<RepositoryRow[]> {
  return db.query.repositories.findMany({
    where: eq(repositories.isActive, true),
    columns: {
      id: true,
      sourceControlProvider: true,
      host: true,
      installationId: true,
      externalRepoId: true,
      fullName: true,
      htmlUrl: true,
    },
  });
}

async function getActiveUserCount(since: Date) {
  const rows = await db
    .select({
      initiatorKind: tasks.initiatorKind,
      initiatorUserId: tasks.initiatorUserId,
      actorExternalId: tasks.actorExternalId,
    })
    .from(tasks)
    .where(gte(tasks.createdAt, since));

  const humanCreatorKeys = rows.flatMap((row) => {
    if (row.initiatorKind !== 'user') {
      return [];
    }

    if (row.initiatorUserId) {
      return [`user:${row.initiatorUserId}`];
    }

    const externalId = normalizeExternalActorId(row.actorExternalId);
    return externalId ? [`external:${externalId}`] : [];
  });

  return new Set(humanCreatorKeys).size;
}

export type AnalyticsPullRequest = {
  sourceControlProvider: SourceControlProvider;
  repoFullName: string;
  number: number;
  state: string;
  authorLogin: string | null;
  createdAt: string;
  mergedAt: string | null;
};

function isInReportingWindow(
  timestamp: string | null,
  since: Date,
  until: Date,
) {
  if (!timestamp) {
    return false;
  }

  const date = new Date(timestamp);
  return date >= since && date <= until;
}

function getLocalDateParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  return {
    year: Number(parts.find((part) => part.type === 'year')?.value),
    month: Number(parts.find((part) => part.type === 'month')?.value),
    day: Number(parts.find((part) => part.type === 'day')?.value),
  };
}

function getLocalDateTimeParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);

  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

function formatLocalDateKey(date: Date, timeZone: string) {
  const { year, month, day } = getLocalDateParts(date, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getManagerStatsWindowStart(
  until: Date,
  timeZone: string,
  frequency: Exclude<ManagerStatsFrequency, 'off'> = 'weekly',
) {
  const localToday = getLocalDateParts(until, timeZone);
  const targetDay =
    frequency === 'daily'
      ? localToday.day
      : frequency === 'monthly'
        ? 1
        : localToday.day - 6;
  const targetDate = new Date(
    Date.UTC(localToday.year, localToday.month - 1, targetDay),
  );
  const targetTimestamp = targetDate.getTime();
  let candidate = new Date(targetTimestamp);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const localCandidate = getLocalDateTimeParts(candidate, timeZone);
    const representedTimestamp = Date.UTC(
      localCandidate.year,
      localCandidate.month - 1,
      localCandidate.day,
      localCandidate.hour,
      localCandidate.minute,
      localCandidate.second,
    );
    candidate = new Date(
      candidate.getTime() + targetTimestamp - representedTimestamp,
    );
  }

  return candidate;
}

export function computeDailyPullRequestActivity(params: {
  pullRequests: AnalyticsPullRequest[];
  until: Date;
  timeZone: string;
}): ManagerStatsDigest['dailyPullRequestActivity'] {
  const localToday = getLocalDateParts(params.until, params.timeZone);
  const labelFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  });
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(
      Date.UTC(
        localToday.year,
        localToday.month - 1,
        localToday.day - 6 + index,
      ),
    );

    return {
      key: date.toISOString().slice(0, 10),
      label: labelFormatter.format(date),
      createdPullRequests: 0,
      mergedPullRequests: 0,
    };
  });
  const dayByKey = new Map(days.map((day) => [day.key, day]));

  for (const pullRequest of params.pullRequests) {
    const created = dayByKey.get(
      formatLocalDateKey(new Date(pullRequest.createdAt), params.timeZone),
    );
    if (created) {
      created.createdPullRequests += 1;
    }

    if (pullRequest.mergedAt) {
      const merged = dayByKey.get(
        formatLocalDateKey(new Date(pullRequest.mergedAt), params.timeZone),
      );
      if (merged) {
        merged.mergedPullRequests += 1;
      }
    }
  }

  return days.map(({ key: _key, ...day }) => day);
}

type ClassifiedPullRequest = {
  pullRequest: AnalyticsPullRequest;
  classification: PullRequestClassification;
};

export function toAnalyticsPullRequests({
  provider,
  repoFullName,
  summaries,
  since,
  until = new Date(8_640_000_000_000_000),
}: {
  provider: SourceControlProvider;
  repoFullName: string;
  summaries: SourceControlPullRequestSummary[];
  since: Date;
  until?: Date;
}): AnalyticsPullRequest[] {
  const byNumber = new Map<number, AnalyticsPullRequest>();

  for (const summary of summaries) {
    if (
      !summary.createdAt ||
      (!isInReportingWindow(summary.createdAt, since, until) &&
        !isInReportingWindow(summary.mergedAt, since, until))
    ) {
      continue;
    }

    const existing = byNumber.get(summary.number);

    if (
      existing &&
      (existing.state === 'merged' || summary.state !== 'merged')
    ) {
      continue;
    }

    byNumber.set(summary.number, {
      sourceControlProvider: provider,
      repoFullName,
      number: summary.number,
      state:
        summary.state === 'open' && summary.draft ? 'draft' : summary.state,
      authorLogin: summary.author?.login ?? null,
      createdAt: summary.createdAt,
      mergedAt: summary.mergedAt,
    });
  }

  return [...byNumber.values()];
}

async function listSourceControlAnalyticsPullRequests({
  repository,
  since,
  until,
}: {
  repository: RepositoryRow;
  since: Date;
  until: Date;
}): Promise<AnalyticsPullRequest[]> {
  const provider = repository.sourceControlProvider;

  const [openResult, mergedResult] = await Promise.all([
    listOpenSourceControlPullRequestsForRepository({
      repository,
      provider,
      limit: SOURCE_CONTROL_ANALYTICS_LIST_LIMIT,
    }),
    listMergedSourceControlPullRequestsForRepository({
      repository,
      provider,
      limit: SOURCE_CONTROL_ANALYTICS_LIST_LIMIT,
      updatedAfter: since,
    }),
  ]);

  for (const warning of [...openResult.warnings, ...mergedResult.warnings]) {
    console.warn(
      `${LOG_PREFIX} ${provider} pull request list warning for ${repository.fullName}: ${warning}`,
    );
  }

  return toAnalyticsPullRequests({
    provider,
    repoFullName: repository.fullName,
    summaries: [...openResult.pullRequests, ...mergedResult.pullRequests],
    since,
    until,
  });
}

export async function getSourceControlAnalyticsPullRequests({
  repositoryRows,
  since,
  until = new Date(8_640_000_000_000_000),
}: {
  repositoryRows: RepositoryRow[];
  since: Date;
  until?: Date;
}): Promise<AnalyticsPullRequest[]> {
  const results: AnalyticsPullRequest[] = [];

  for (const repository of repositoryRows) {
    try {
      results.push(
        ...(await listSourceControlAnalyticsPullRequests({
          repository,
          since,
          until,
        })),
      );
    } catch (error) {
      console.warn(
        `${LOG_PREFIX} Failed to list ${repository.sourceControlProvider} pull requests for ${repository.fullName}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return results;
}

async function getGitHubAnalyticsPullRequests({
  actorUserId,
  repositoryIds,
  since,
  until,
}: {
  actorUserId: string | null;
  repositoryIds: string[];
  since: Date;
  until: Date;
}): Promise<AnalyticsPullRequest[]> {
  if (repositoryIds.length === 0) {
    return [];
  }

  if (!actorUserId) {
    console.warn(
      `${LOG_PREFIX} Skipping ${repositoryIds.length} GitHub repositories: no GitHub actor is available.`,
    );
    return [];
  }

  await GitHub.resolveConfiguredGitHubAppSlug();

  const items = await GitHub.getUpdatedPullRequestsForAnalytics({
    userId: actorUserId,
    repositoryIds,
    updatedAfter: new Date(since.getTime() - 1),
  });

  return items.flatMap((item) =>
    isInReportingWindow(item.createdAt, since, until) ||
    isInReportingWindow(item.mergedAt, since, until)
      ? [
          {
            sourceControlProvider: 'github' as const,
            repoFullName: item.repoFullName,
            number: item.number,
            state: item.state,
            authorLogin: item.authorLogin,
            createdAt: item.createdAt,
            mergedAt: item.mergedAt,
          },
        ]
      : [],
  );
}

export function summarizeRoomotePullRequests({
  pullRequests,
  metadataByKey,
}: {
  pullRequests: AnalyticsPullRequest[];
  metadataByKey: Map<string, PullRequestMetadata>;
}) {
  const roomotePullRequests: ClassifiedPullRequest[] = [];

  for (const pullRequest of pullRequests) {
    const metadata = metadataByKey.get(
      getPullRequestKey(
        pullRequest.sourceControlProvider,
        pullRequest.repoFullName,
        pullRequest.number,
      ),
    );
    const isAuthorMatch =
      pullRequest.sourceControlProvider === 'github' &&
      isRoomoteGitHubPullRequestAuthor(pullRequest.authorLogin);

    if (!metadata && !isAuthorMatch) {
      continue;
    }

    const classification: PullRequestClassification =
      !metadata || metadata.classification === 'authored' || isAuthorMatch
        ? 'authored'
        : 'reviewed';

    roomotePullRequests.push({ pullRequest, classification });
  }

  const authored = roomotePullRequests.filter(
    (entry) => entry.classification === 'authored',
  );
  const reviewed = roomotePullRequests.filter(
    (entry) => entry.classification === 'reviewed',
  );
  const mergedAuthored = authored.filter(
    (entry) => entry.pullRequest.state === 'merged',
  );

  return { roomotePullRequests, authored, reviewed, mergedAuthored };
}

export function computeMostActiveRepo(
  pullRequests: AnalyticsPullRequest[],
): ManagerStatsDigest['mostActiveRepo'] {
  const repoCounts = new Map<
    string,
    {
      fullName: string;
      pullRequestCount: number;
    }
  >();

  for (const pullRequest of pullRequests) {
    const key = `${pullRequest.sourceControlProvider}:${pullRequest.repoFullName.toLowerCase()}`;
    const existing = repoCounts.get(key);

    if (existing) {
      existing.pullRequestCount += 1;
    } else {
      repoCounts.set(key, {
        fullName: pullRequest.repoFullName,
        pullRequestCount: 1,
      });
    }
  }

  return (
    [...repoCounts.entries()].sort(([leftKey, left], [rightKey, right]) => {
      if (right.pullRequestCount !== left.pullRequestCount) {
        return right.pullRequestCount - left.pullRequestCount;
      }

      return leftKey.localeCompare(rightKey);
    })[0]?.[1] ?? null
  );
}

export function computeTopUsers(
  pullRequests: AnalyticsPullRequest[],
  metadataByKey: Map<string, PullRequestMetadata>,
): ManagerStatsDigest['topUsers'] {
  const userCounts = new Map<string, number>();

  for (const pullRequest of pullRequests) {
    const metadata = metadataByKey.get(
      getPullRequestKey(
        pullRequest.sourceControlProvider,
        pullRequest.repoFullName,
        pullRequest.number,
      ),
    );

    if (metadata?.initiatorKind !== 'user') {
      continue;
    }

    userCounts.set(
      metadata.userLabel,
      (userCounts.get(metadata.userLabel) ?? 0) + 1,
    );
  }

  return [...userCounts.entries()]
    .map(([label, pullRequestCount]) => ({
      label,
      pullRequestCount,
    }))
    .sort((left, right) => {
      if (right.pullRequestCount !== left.pullRequestCount) {
        return right.pullRequestCount - left.pullRequestCount;
      }

      return left.label.localeCompare(right.label);
    })
    .slice(0, 5);
}

export async function buildManagerStatsDigest(params: {
  actorUserId: string | null;
  since: Date;
  until: Date;
  timeZone: string;
}) {
  const repositoryRows = await getAnalyticsRepositories();

  if (repositoryRows.length === 0) {
    return {
      activeUsers: await getActiveUserCount(params.since),
      roomotePullRequests: 0,
      authoredPullRequests: 0,
      reviewedPullRequests: 0,
      totalPullRequests: 0,
      roomotePullRequestPercentage: 0,
      mergedRoomotePullRequests: 0,
      mergedRoomotePullRequestPercentage: 0,
      additions: 0,
      deletions: 0,
      locScope: 'all',
      mostActiveRepo: null,
      topUsers: [],
      dailyPullRequestActivity: computeDailyPullRequestActivity({
        pullRequests: [],
        until: params.until,
        timeZone: params.timeZone,
      }),
    } satisfies ManagerStatsDigest;
  }

  const githubRepositoryIds = repositoryRows
    .filter((repository) => repository.sourceControlProvider === 'github')
    .map((repository) => repository.id);
  const sourceControlRepositories = repositoryRows.filter(
    (repository) => repository.sourceControlProvider !== 'github',
  );

  const [githubPullRequests, sourceControlPullRequests, metadataByKey] =
    await Promise.all([
      getGitHubAnalyticsPullRequests({
        actorUserId: params.actorUserId,
        repositoryIds: githubRepositoryIds,
        since: params.since,
        until: params.until,
      }),
      getSourceControlAnalyticsPullRequests({
        repositoryRows: sourceControlRepositories,
        since: params.since,
        until: params.until,
      }),
      getRoomotePullRequestMetadataByKey(),
    ]);

  const activityPullRequests = [
    ...githubPullRequests,
    ...sourceControlPullRequests,
  ];
  const pullRequests = activityPullRequests.filter((pullRequest) =>
    isInReportingWindow(pullRequest.createdAt, params.since, params.until),
  );

  const {
    roomotePullRequests: classifiedPullRequests,
    authored,
    reviewed,
    mergedAuthored,
  } = summarizeRoomotePullRequests({ pullRequests, metadataByKey });

  const roomotePullRequests = classifiedPullRequests.map(
    (entry) => entry.pullRequest,
  );
  const mergedRoomotePullRequests = mergedAuthored.map(
    (entry) => entry.pullRequest,
  );

  let additions = 0;
  let deletions = 0;

  const githubRoomotePullRequests = roomotePullRequests.filter(
    (pullRequest) => pullRequest.sourceControlProvider === 'github',
  );
  const locScope: ManagerStatsDigest['locScope'] =
    githubRoomotePullRequests.length === roomotePullRequests.length
      ? 'all'
      : 'github_only';

  if (params.actorUserId) {
    for (const pullRequest of githubRoomotePullRequests) {
      const [owner, repo] = pullRequest.repoFullName.split('/');

      if (!owner || !repo) {
        continue;
      }

      try {
        const details = await GitHub.getPullRequest({
          userId: params.actorUserId,
          owner,
          repo,
          prNumber: pullRequest.number,
        });

        if (!details.success) {
          continue;
        }

        additions += details.data.additions ?? 0;
        deletions += details.data.deletions ?? 0;
      } catch (error) {
        console.warn(
          `${LOG_PREFIX} Failed to load PR details for ${pullRequest.repoFullName}#${pullRequest.number}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  const mostActiveRepo = computeMostActiveRepo(roomotePullRequests);
  const topUsers = computeTopUsers(roomotePullRequests, metadataByKey);

  return {
    activeUsers: await getActiveUserCount(params.since),
    roomotePullRequests: roomotePullRequests.length,
    authoredPullRequests: authored.length,
    reviewedPullRequests: reviewed.length,
    totalPullRequests: pullRequests.length,
    roomotePullRequestPercentage:
      pullRequests.length === 0
        ? 0
        : (roomotePullRequests.length / pullRequests.length) * 100,
    mergedRoomotePullRequests: mergedRoomotePullRequests.length,
    mergedRoomotePullRequestPercentage:
      authored.length === 0
        ? 0
        : (mergedRoomotePullRequests.length / authored.length) * 100,
    additions,
    deletions,
    locScope,
    mostActiveRepo,
    topUsers,
    dailyPullRequestActivity: computeDailyPullRequestActivity({
      pullRequests: activityPullRequests,
      until: params.until,
      timeZone: params.timeZone,
    }),
  } satisfies ManagerStatsDigest;
}
