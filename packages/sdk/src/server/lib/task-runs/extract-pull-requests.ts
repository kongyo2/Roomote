import {
  db,
  taskPullRequests,
  taskRuns,
  and,
  eq,
  projectPendingPrReviewEventsForAssociation,
  repositories,
} from '@roomote/db/server';
import type { TaskRun } from '@roomote/db/server';
import { createTaskRunGitHubToken, getOctokit } from '@roomote/github';
import type { PullRequestStatus } from '@roomote/types';
import type { ParsedPR } from '../../../pull-request-links';

export {
  detectPullRequestsFromToolResultEnvelope,
  parsePRFromOutput,
  parsePRsFromAuthoritativeToolResultOutput,
  parsePRsFromGhPrCheckoutToolResult,
  parsePRsFromGhPrCreateToolResult,
  parsePRsFromGhPrListToolResult,
  parsePRsFromText,
} from '../../../pull-request-links';

async function fetchPrDetails(
  taskRun: TaskRun,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<{
  title: string;
  status: PullRequestStatus;
  baseRef: string | null;
  baseSha: string | null;
} | null> {
  try {
    const token = await createTaskRunGitHubToken(taskRun);
    const octokit = getOctokit(token);

    const { data } = await octokit.rest.pulls.get({
      owner,
      repo,
      pull_number: prNumber,
    });

    let status: PullRequestStatus;

    if (data.merged) {
      status = 'merged';
    } else if (data.state === 'closed') {
      status = 'closed';
    } else if (data.draft) {
      status = 'draft';
    } else {
      status = 'open';
    }

    return {
      title: data.title,
      status,
      baseRef: data.base.ref || null,
      baseSha: data.base.sha || null,
    };
  } catch (error) {
    console.warn(
      `[fetchPrDetails] Failed to fetch details for ${owner}/${repo}#${prNumber}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return null;
  }
}

export async function persistDetectedPullRequest({
  taskId,
  runId,
  pr,
}: {
  taskId: string;
  runId: number;
  pr: ParsedPR;
}): Promise<void> {
  const taskRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });

  const [owner, repoName] = pr.repository.split('/');
  let prTitle: string | null = null;
  let status: PullRequestStatus | null = null;
  let baseRef: string | null = null;
  let baseSha: string | null = null;
  let fetchedPrDetails = false;

  if (taskRun && owner && repoName) {
    const details = await fetchPrDetails(taskRun, owner, repoName, pr.number);

    if (details) {
      fetchedPrDetails = true;
      prTitle = details.title;
      status = details.status;
      baseRef = details.baseRef;
      baseSha = details.baseSha;
    }
  }

  const linkedRepository = await db.query.repositories.findFirst({
    where: and(
      eq(repositories.sourceControlProvider, 'github'),
      eq(repositories.fullName, pr.repository),
    ),
    columns: { id: true },
  });

  await db.transaction(async (tx) => {
    await tx
      .insert(taskPullRequests)
      .values({
        taskId,
        sourceControlProvider: 'github',
        host: 'github.com',
        repositoryId: linkedRepository?.id ?? null,
        prUrl: pr.url,
        prNumber: pr.number,
        prTitle,
        repository: pr.repository,
        status,
        prBaseRef: baseRef,
        prBaseSha: baseSha,
      })
      .onConflictDoUpdate({
        target: [taskPullRequests.taskId, taskPullRequests.prUrl],
        set: {
          sourceControlProvider: 'github',
          host: 'github.com',
          ...(linkedRepository && { repositoryId: linkedRepository.id }),
          ...(prTitle !== null && { prTitle }),
          ...(status !== null && { status }),
          ...(fetchedPrDetails && { prBaseRef: baseRef, prBaseSha: baseSha }),
          updatedAt: new Date(),
        },
      });
    await projectPendingPrReviewEventsForAssociation(tx, {
      taskId,
      sourceControlProvider: 'github',
      repository: pr.repository,
      prNumber: pr.number,
    });
  });
}
