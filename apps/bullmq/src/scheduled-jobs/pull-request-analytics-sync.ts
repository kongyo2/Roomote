import { Queue } from 'bullmq';

import {
  enrichPullRequestFacts,
  syncGitHubPullRequestFactsForAllOrgs,
  syncSourceControlPullRequestFacts,
} from '@roomote/sdk/server';

import { getRedis } from '../redis';
import { ScheduledJobName } from '../types';

const LOG_PREFIX = '[pullRequestAnalyticsSync]';

let followUpQueue: Queue | null = null;

export function resetPullRequestAnalyticsFollowUpQueueForTests(): void {
  followUpQueue = null;
}

async function enqueueBrainCollectorsFollowUp(): Promise<void> {
  try {
    if (!followUpQueue) {
      followUpQueue = new Queue('scheduled-jobs', {
        connection: getRedis(),
        defaultJobOptions: {
          attempts: 1,
          removeOnComplete: { age: 3600, count: 10 },
          removeOnFail: { age: 3600 },
        },
      });
    }

    const minuteBucket = Math.floor(Date.now() / 60_000);
    await followUpQueue.add(
      ScheduledJobName.BrainCollectors,
      { reason: 'pull-request-analytics-sync' },
      { jobId: `brain-collectors-post-pr-sync-${minuteBucket}` },
    );
  } catch (error) {
    console.warn(
      `${LOG_PREFIX} failed to enqueue BrainCollectors follow-up:`,
      error instanceof Error ? error.message : error,
    );
  }
}

export async function pullRequestAnalyticsSyncJob(
  opts: { manualTrigger?: boolean; chainBrainCollectors?: boolean } = {},
) {
  console.log(
    `${LOG_PREFIX} Starting sync${opts.manualTrigger ? ' (manual)' : ''}`,
  );

  const results = [
    ...(await syncGitHubPullRequestFactsForAllOrgs()),
    await syncSourceControlPullRequestFacts(),
  ];
  const totals = results.reduce(
    (acc, result) => ({
      eligibleRepositories:
        acc.eligibleRepositories + result.eligibleRepositories,
      processedRepositories:
        acc.processedRepositories + result.processedRepositories,
      failedRepositories: acc.failedRepositories + result.failedRepositories,
      cooledDownRepositories:
        acc.cooledDownRepositories + result.cooledDownRepositories,
    }),
    {
      eligibleRepositories: 0,
      processedRepositories: 0,
      failedRepositories: 0,
      cooledDownRepositories: 0,
    },
  );

  console.log(
    `${LOG_PREFIX} Completed: ${totals.processedRepositories}/${totals.eligibleRepositories} processed, ${totals.failedRepositories} failed, ${totals.cooledDownRepositories} cooled down`,
  );

  if (opts.chainBrainCollectors) {
    await enqueueBrainCollectorsFollowUp();
  }

  try {
    await enrichPullRequestFacts();
  } catch (error) {
    console.warn(
      `${LOG_PREFIX} enrichment pass failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
