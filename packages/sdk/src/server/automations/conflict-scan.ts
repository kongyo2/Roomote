import {
  db,
  githubInstallations,
  repositories,
  taskPullRequests,
  taskRuns,
  tasks,
  DEFAULT_CONFLICT_RESOLUTION_IDLE_WINDOW_MS,
  DEFAULT_CONFLICT_RESOLVER_LABEL,
  findActiveGitHubBranchWork,
  getAutomationRuntime,
  hasRecentGitHubBranchCommit,
  isNull,
  eq,
  and,
  or,
  inArray,
  recordAutomationRunOutcome,
} from '@roomote/db/server';
import {
  getCommitCommittedAt,
  getInstallationOctokit,
  isRepoSkipped,
} from '@roomote/github';
import { enqueueTask } from '@roomote/cloud-agents/server';
import {
  TaskPayloadKind,
  RunStatus,
  DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS,
  isConflictResolverMaxPrAgeDays,
  type SourceControlProvider,
} from '@roomote/types';
import { Env } from '@roomote/env';

import {
  CONFLICT_RESOLUTION_COMMENT_MARKER,
  DEFAULT_CONFLICT_SCAN_LOOKBACK_DAYS,
} from '@roomote/types';

import {
  getSourceControlPullRequestDetailsForRepository,
  listOpenSourceControlPullRequestsForRepository,
} from '../lib/pull-requests/source-control-pull-request-reads';
import type { RepositoryRow } from '../lib/pull-requests/source-control-pull-request-shared';

import {
  emptyJobResult,
  resolveAutomationRunContext,
  type AutomationJobResult,
  type AutomationRunOpts,
} from './types';

const LOG_PREFIX = '[conflictScan]';

const PROVIDER_NEUTRAL_SCAN_PROVIDERS = [
  'gitlab',
  'ado',
  'gitea',
] as const satisfies readonly SourceControlProvider[];

const PROVIDER_NEUTRAL_SCAN_LIST_LIMIT = 200;

interface ActiveInstallation {
  installationId: number;
}

async function findEligibleInstallations(): Promise<ActiveInstallation[]> {
  return db
    .select({
      installationId: githubInstallations.installationId,
    })
    .from(githubInstallations)
    .where(isNull(githubInstallations.suspendedAt));
}

async function getActiveRepos(
  installationId: number,
): Promise<Array<{ id: string; fullName: string; host: string | null }>> {
  const installRow = await db.query.githubInstallations.findFirst({
    where: eq(githubInstallations.installationId, installationId),
  });

  if (!installRow) {
    return [];
  }

  const repos = await db
    .select({
      id: repositories.id,
      fullName: repositories.fullName,
      host: repositories.host,
    })
    .from(repositories)
    .where(eq(repositories.installationId, installRow.id));

  return repos;
}

async function getActiveProviderNeutralRepos(): Promise<RepositoryRow[]> {
  return db
    .select({
      id: repositories.id,
      sourceControlProvider: repositories.sourceControlProvider,
      host: repositories.host,
      installationId: repositories.installationId,
      externalRepoId: repositories.externalRepoId,
      fullName: repositories.fullName,
      htmlUrl: repositories.htmlUrl,
    })
    .from(repositories)
    .where(
      and(
        eq(repositories.isActive, true),
        inArray(repositories.sourceControlProvider, [
          ...PROVIDER_NEUTRAL_SCAN_PROVIDERS,
        ]),
      ),
    );
}

async function hasActiveResolutionRun(
  repoFullName: string,
  prNumber: number,
  sourceControlProvider: SourceControlProvider,
  host?: string | null,
): Promise<boolean> {
  const activeStatuses = [RunStatus.Pending, RunStatus.Running];

  const existing = await db
    .select({ id: taskRuns.id })
    .from(tasks)
    .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, tasks.id))
    .innerJoin(taskRuns, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        eq(tasks.workflow, 'pr_conflict_resolve'),
        eq(taskPullRequests.sourceControlProvider, sourceControlProvider),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        ...(host
          ? [or(eq(taskPullRequests.host, host), isNull(taskPullRequests.host))]
          : []),
        inArray(taskRuns.status, activeStatuses),
      ),
    )
    .limit(1);

  return existing.length > 0;
}

const CONFLICT_RESOLVER_INTERVAL_MS: Record<string, number> = {
  every_hour: 60 * 60 * 1000,
  every_6_hours: 6 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
};

export async function conflictScanJob(
  opts: AutomationRunOpts,
): Promise<AutomationJobResult> {
  console.log(`${LOG_PREFIX} Starting scheduled conflict scan`);

  const result = emptyJobResult();
  const { isExplicitRun, taskTrigger } = resolveAutomationRunContext(
    opts.context,
  );

  const runtime = await getAutomationRuntime('conflict_resolver');
  const frequency = runtime.enabled ? runtime.scheduleMode : 'off';
  const intervalMs =
    frequency === 'on_demand'
      ? isExplicitRun
        ? 0
        : undefined
      : frequency
        ? CONFLICT_RESOLVER_INTERVAL_MS[frequency]
        : undefined;

  if (!frequency || frequency === 'off' || intervalMs === undefined) {
    result.skippedReason = 'Automation is disabled.';
    return result;
  }

  if (
    !isExplicitRun &&
    intervalMs &&
    runtime.lastRunAt &&
    Date.now() - runtime.lastRunAt.getTime() < intervalMs
  ) {
    console.log(
      `${LOG_PREFIX} Skipping deployment: last run ${Math.round((Date.now() - runtime.lastRunAt.getTime()) / 60_000)}m ago, interval ${Math.round(intervalMs / 60_000)}m`,
    );
    result.skippedReason = 'Not due yet.';
    return result;
  }

  const rawMaxPrAgeDays = runtime.settings.maxPrAgeDays;
  const conflictResolverMaxPrAgeDays =
    typeof rawMaxPrAgeDays === 'number' &&
    isConflictResolverMaxPrAgeDays(rawMaxPrAgeDays)
      ? rawMaxPrAgeDays
      : DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS;
  const conflictResolverLabel =
    typeof runtime.settings.label === 'string' && runtime.settings.label.trim()
      ? runtime.settings.label
      : DEFAULT_CONFLICT_RESOLVER_LABEL;

  const installations = await findEligibleInstallations();
  const providerNeutralRepos = await getActiveProviderNeutralRepos();

  if (installations.length === 0 && providerNeutralRepos.length === 0) {
    result.skippedReason =
      'No active GitHub installation or GitLab/Azure DevOps/Gitea repositories.';
  }

  let totalCandidates = 0;
  let totalConflicting = 0;

  for (const { installationId } of installations) {
    console.log(`${LOG_PREFIX} Scanning installation ${installationId}`);

    let candidateCount = 0;
    let conflictingCount = 0;
    let launchedTaskCount = 0;
    let notificationCount = 0;

    try {
      const octokit = await getInstallationOctokit({ installationId });
      const repos = await getActiveRepos(installationId);

      for (const repo of repos) {
        if (isRepoSkipped(repo.fullName)) {
          console.log(
            `${LOG_PREFIX} Skipping scheduled conflict scan for ${repo.fullName}`,
          );
          continue;
        }

        const [owner, repoName] = repo.fullName.split('/');

        if (!owner || !repoName) {
          continue;
        }

        const oldestAllowedUpdatedAt = new Date();
        oldestAllowedUpdatedAt.setDate(
          oldestAllowedUpdatedAt.getDate() -
            DEFAULT_CONFLICT_SCAN_LOOKBACK_DAYS,
        );
        const oldestAllowedCreatedAt = new Date();
        oldestAllowedCreatedAt.setDate(
          oldestAllowedCreatedAt.getDate() - conflictResolverMaxPrAgeDays,
        );

        const prs = await octokit.paginate(octokit.rest.pulls.list, {
          owner,
          repo: repoName,
          state: 'open',
          sort: 'updated',
          direction: 'desc',
          per_page: 100,
        });

        for (const pr of prs) {
          const hasLabel = pr.labels.some(
            (l) => l.name === conflictResolverLabel,
          );

          if (!hasLabel) {
            continue;
          }

          const updatedAt = new Date(pr.updated_at);

          if (updatedAt < oldestAllowedUpdatedAt) {
            break;
          }

          const createdAt = new Date(pr.created_at);

          if (createdAt < oldestAllowedCreatedAt) {
            continue;
          }

          totalCandidates++;
          candidateCount++;

          const { data: prDetail } = await octokit.rest.pulls.get({
            owner,
            repo: repoName,
            pull_number: pr.number,
          });

          if (prDetail.mergeable === false) {
            totalConflicting++;
            conflictingCount++;

            console.log(
              `${LOG_PREFIX} PR ${repo.fullName}#${pr.number} has conflicts`,
            );

            if (
              await hasActiveResolutionRun(repo.fullName, pr.number, 'github')
            ) {
              console.log(
                `${LOG_PREFIX} Active resolution run exists for ${repo.fullName}#${pr.number} — skipping`,
              );
              continue;
            }

            const activeBranchWork = await findActiveGitHubBranchWork({
              repoFullName: repo.fullName,
              prNumber: pr.number,
              branchName: pr.head.ref,
            });

            if (activeBranchWork) {
              console.log(
                `${LOG_PREFIX} Skipping ${repo.fullName}#${pr.number} — active Roomote run ${activeBranchWork.runId} (${activeBranchWork.type}, match=${activeBranchWork.match}) is still working on the branch`,
              );
              continue;
            }

            const latestCommitAt = await getCommitCommittedAt({
              octokit,
              owner: pr.head.repo?.owner?.login ?? owner,
              repo: pr.head.repo?.name ?? repoName,
              ref: pr.head.sha,
            });

            if (!latestCommitAt) {
              console.warn(
                `${LOG_PREFIX} Skipping ${repo.fullName}#${pr.number} — could not determine head commit timestamp for ${pr.head.sha}`,
              );
              continue;
            }

            if (hasRecentGitHubBranchCommit({ latestCommitAt })) {
              console.log(
                `${LOG_PREFIX} Skipping ${repo.fullName}#${pr.number} — head branch had a recent commit at ${latestCommitAt.toISOString()} (idle window ${Math.round(DEFAULT_CONFLICT_RESOLUTION_IDLE_WINDOW_MS / 60_000)}m)`,
              );
              continue;
            }

            try {
              const prAuthorId = pr.user?.id;
              const prAuthorLogin = pr.user?.login;

              const launchResult = await enqueueTask({
                task: {
                  type: TaskPayloadKind.GithubPrConflictResolve,
                  payload: {
                    repo: repo.fullName,
                    prNumber: pr.number,
                    prTitle: pr.title,
                    prUrl: pr.html_url,
                    headRef: pr.head.ref,
                    baseRef: pr.base.ref,
                  },
                  githubLogin: prAuthorLogin,
                  githubUserId: prAuthorId,
                },
                initiator: {
                  kind: 'automation',
                  key: 'conflict_resolver',
                  ...(prAuthorId != null
                    ? {
                        actor: {
                          externalId: String(prAuthorId),
                          displayName: prAuthorLogin,
                        },
                      }
                    : {}),
                },
                workflow: 'pr_conflict_resolve',
                surface: 'github',
                trigger: taskTrigger,
                prLinkage: {
                  provider: 'github',
                  host: repo.host ?? 'github.com',
                  repositoryId: repo.id,
                  repository: repo.fullName,
                  prNumber: pr.number,
                  prUrl: pr.html_url,
                  prTitle: pr.title,
                  prSha: pr.head.sha,
                  prBaseRef: pr.base.ref,
                  prBaseSha: pr.base.sha,
                },
              });

              launchedTaskCount++;
              result.launchedTaskId ??= launchResult.taskId;
              console.log(
                `${LOG_PREFIX} Launched conflict resolution task run ${launchResult.id} for ${repo.fullName}#${pr.number}`,
              );

              try {
                const commentBody = `I see some merge conflicts here. [Working on them now...](${Env.R_APP_URL}/task/${launchResult.taskId})`;
                await octokit.rest.issues.createComment({
                  owner,
                  repo: repoName,
                  issue_number: pr.number,
                  body: [CONFLICT_RESOLUTION_COMMENT_MARKER, commentBody].join(
                    '\n',
                  ),
                });
              } catch (commentError) {
                console.error(
                  `${LOG_PREFIX} Failed to post "working on it" comment on ${repo.fullName}#${pr.number}:`,
                  commentError instanceof Error
                    ? commentError.message
                    : commentError,
                );
              }
            } catch (error) {
              console.error(
                `${LOG_PREFIX} Failed to enqueue resolution for ${repo.fullName}#${pr.number}:`,
                error instanceof Error ? error.message : error,
              );

              await postNotificationComment(
                octokit,
                owner,
                repoName,
                pr.number,
              );
              notificationCount++;
            }
          }
        }
      }

      result.completed = true;

      if (candidateCount === 0) {
        result.skippedReason ??= 'No labeled conflict candidates found.';
      }

      console.log(
        `${LOG_PREFIX} Installation ${installationId}: ${candidateCount} candidates, ${conflictingCount} conflicting, ${launchedTaskCount} launched, ${notificationCount} notified`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(message);

      console.error(
        `${LOG_PREFIX} Error scanning installation ${installationId}:`,
        message,
      );
    }
  }

  if (providerNeutralRepos.length > 0) {
    const providerCounts = await scanProviderNeutralRepos({
      repos: providerNeutralRepos,
      conflictResolverLabel,
      conflictResolverMaxPrAgeDays,
      taskTrigger,
      result,
    });

    totalCandidates += providerCounts.candidateCount;
    totalConflicting += providerCounts.conflictingCount;
  }

  if (installations.length > 0 || providerNeutralRepos.length > 0) {
    const combinedStatus =
      result.errors.length > 0
        ? 'failed'
        : totalCandidates > 0
          ? 'succeeded'
          : 'skipped';

    await recordAutomationRunOutcome(db, {
      key: 'conflict_resolver',
      status: combinedStatus,
      at: new Date(),
      ...(combinedStatus === 'failed'
        ? { error: result.errors.join('; ') }
        : {}),
    });
  }

  console.log(
    `${LOG_PREFIX} Scan complete: ${totalCandidates} candidates, ${totalConflicting} conflicting`,
  );

  return result;
}

async function scanProviderNeutralRepos({
  repos,
  conflictResolverLabel,
  conflictResolverMaxPrAgeDays,
  taskTrigger,
  result,
}: {
  repos: RepositoryRow[];
  conflictResolverLabel: string;
  conflictResolverMaxPrAgeDays: number;
  taskTrigger: 'schedule' | 'manual' | 'webhook';
  result: AutomationJobResult;
}): Promise<{ candidateCount: number; conflictingCount: number }> {
  let candidateCount = 0;
  let conflictingCount = 0;
  let launchedTaskCount = 0;

  try {
    for (const repo of repos) {
      if (isRepoSkipped(repo.fullName)) {
        console.log(
          `${LOG_PREFIX} Skipping scheduled conflict scan for ${repo.fullName}`,
        );
        continue;
      }

      const provider = repo.sourceControlProvider;

      const oldestAllowedUpdatedAt = new Date();
      oldestAllowedUpdatedAt.setDate(
        oldestAllowedUpdatedAt.getDate() - DEFAULT_CONFLICT_SCAN_LOOKBACK_DAYS,
      );
      const oldestAllowedCreatedAt = new Date();
      oldestAllowedCreatedAt.setDate(
        oldestAllowedCreatedAt.getDate() - conflictResolverMaxPrAgeDays,
      );

      const listResult = await listOpenSourceControlPullRequestsForRepository({
        repository: repo,
        provider,
        limit: PROVIDER_NEUTRAL_SCAN_LIST_LIMIT,
      });

      for (const pr of listResult.pullRequests) {
        if (!pr.labels?.includes(conflictResolverLabel)) {
          continue;
        }

        if (pr.updatedAt && new Date(pr.updatedAt) < oldestAllowedUpdatedAt) {
          continue;
        }

        if (pr.createdAt && new Date(pr.createdAt) < oldestAllowedCreatedAt) {
          continue;
        }

        candidateCount++;

        let mergeable = pr.mergeable;

        if (mergeable === null) {
          const detail = await getSourceControlPullRequestDetailsForRepository({
            repository: repo,
            provider,
            prNumber: pr.number,
          });
          mergeable = detail.mergeable;
        }

        if (mergeable !== false) {
          continue;
        }

        conflictingCount++;
        console.log(
          `${LOG_PREFIX} PR ${repo.fullName}#${pr.number} has conflicts`,
        );

        if (
          await hasActiveResolutionRun(
            repo.fullName,
            pr.number,
            provider,
            repo.host,
          )
        ) {
          console.log(
            `${LOG_PREFIX} Active resolution run exists for ${repo.fullName}#${pr.number} — skipping`,
          );
          continue;
        }

        const activeBranchWork = await findActiveGitHubBranchWork({
          repoFullName: repo.fullName,
          prNumber: pr.number,
          branchName: pr.sourceBranch,
          sourceControlProvider: provider,
          host: repo.host,
        });

        if (activeBranchWork) {
          console.log(
            `${LOG_PREFIX} Skipping ${repo.fullName}#${pr.number} — active Roomote run ${activeBranchWork.runId} (${activeBranchWork.type}, match=${activeBranchWork.match}) is still working on the branch`,
          );
          continue;
        }

        try {
          const launchResult = await enqueueTask({
            task: {
              type: TaskPayloadKind.GithubPrConflictResolve,
              payload: {
                repo: repo.fullName,
                prNumber: pr.number,
                prTitle: pr.title,
                prUrl: pr.url,
                headRef: pr.sourceBranch,
                baseRef: pr.targetBranch,
                sourceControlProvider: provider,
                ...(repo.host ? { sourceControlHost: repo.host } : {}),
              },
            },
            initiator: {
              kind: 'automation',
              key: 'conflict_resolver',
              ...(pr.author?.id
                ? {
                    actor: {
                      externalId: pr.author.id,
                      displayName: pr.author.login ?? undefined,
                    },
                  }
                : {}),
            },
            workflow: 'pr_conflict_resolve',
            surface: provider,
            trigger: taskTrigger,
            prLinkage: {
              provider,
              ...(repo.host ? { host: repo.host } : {}),
              repositoryId: repo.id,
              repository: repo.fullName,
              prNumber: pr.number,
              prUrl: pr.url,
              prTitle: pr.title,
              prSha: pr.headSha ?? undefined,
              prBaseRef: pr.targetBranch,
              prBaseSha: pr.baseSha ?? undefined,
            },
          });

          launchedTaskCount++;
          result.launchedTaskId ??= launchResult.taskId;
          console.log(
            `${LOG_PREFIX} Launched conflict resolution task run ${launchResult.id} for ${repo.fullName}#${pr.number}`,
          );
        } catch (error) {
          console.error(
            `${LOG_PREFIX} Failed to enqueue resolution for ${repo.fullName}#${pr.number}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    }

    result.completed = true;

    if (candidateCount === 0) {
      result.skippedReason ??= 'No labeled conflict candidates found.';
    }

    console.log(
      `${LOG_PREFIX} Provider-neutral repos: ${candidateCount} candidates, ${conflictingCount} conflicting, ${launchedTaskCount} launched`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result.errors.push(message);

    console.error(
      `${LOG_PREFIX} Error scanning provider-neutral repositories:`,
      message,
    );
  }

  return { candidateCount, conflictingCount };
}

async function postNotificationComment(
  octokit: Awaited<ReturnType<typeof getInstallationOctokit>>,
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<void> {
  await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body: 'This PR has merge conflicts that need to be resolved.',
  });
}
