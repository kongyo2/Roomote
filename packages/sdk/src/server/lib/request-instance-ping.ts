import { Queue } from 'bullmq';

import { getRedis } from '@roomote/redis';

const SCHEDULED_JOBS_QUEUE = 'scheduled-jobs';
const INSTANCE_PING_JOB = 'InstancePing';
const BRAIN_BACKFILL_JOBS = [
  'BrainOutboxDrain',
  'BrainCollectors',
  'PullRequestAnalyticsSync',
] as const;

let queue: Queue | null = null;

function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(SCHEDULED_JOBS_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: { age: 3600, count: 10 },
        removeOnFail: { age: 3600 },
      },
    });
  }

  return queue;
}

export function resetInstancePingQueueForTests(): void {
  queue = null;
}

export async function requestInstancePing(reason: string): Promise<void> {
  try {
    const minuteBucket = Math.floor(Date.now() / 60_000);
    await getQueue().add(
      INSTANCE_PING_JOB,
      { reason },
      { jobId: `instance-ping-request-${minuteBucket}` },
    );
  } catch (error) {
    console.warn(
      `[requestInstancePing] failed to enqueue (reason=${reason}):`,
      error instanceof Error ? error.message : error,
    );
  }
}

export async function requestBrainBackfill(reason: string): Promise<void> {
  try {
    const minuteBucket = Math.floor(Date.now() / 60_000);
    await Promise.all(
      BRAIN_BACKFILL_JOBS.map((jobName) =>
        getQueue().add(
          jobName,
          jobName === 'PullRequestAnalyticsSync'
            ? { reason, chainBrainCollectors: true }
            : { reason },
          { jobId: `brain-backfill-request-${jobName}-${minuteBucket}` },
        ),
      ),
    );
  } catch (error) {
    console.warn(
      `[requestBrainBackfill] failed to enqueue (reason=${reason}):`,
      error instanceof Error ? error.message : error,
    );
  }
}
