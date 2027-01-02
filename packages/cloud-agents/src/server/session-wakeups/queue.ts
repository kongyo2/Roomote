import { Queue } from 'bullmq';

import { getRedis } from '@roomote/redis';

export const SESSION_WAKEUP_QUEUE_NAME = 'session-wakeups';
export const SESSION_WAKEUP_FIRE_JOB_NAME = 'fire';

export type SessionWakeupFireJob = {
  wakeupId: string;
  runAt: number;
};

let sessionWakeupQueue: Queue<SessionWakeupFireJob> | null = null;

function getSessionWakeupQueue(): Queue<SessionWakeupFireJob> {
  sessionWakeupQueue ??= new Queue<SessionWakeupFireJob>(
    SESSION_WAKEUP_QUEUE_NAME,
    {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    },
  );
  return sessionWakeupQueue;
}

export function buildSessionWakeupFireJobId(job: SessionWakeupFireJob): string {
  return `${job.wakeupId}-${job.runAt}`;
}

export async function enqueueSessionWakeupFire(
  job: SessionWakeupFireJob,
): Promise<void> {
  await getSessionWakeupQueue().add(SESSION_WAKEUP_FIRE_JOB_NAME, job, {
    jobId: buildSessionWakeupFireJobId(job),
    delay: Math.max(0, job.runAt - Date.now()),
  });
}

export function enqueueSessionWakeupFireBestEffort(
  job: SessionWakeupFireJob,
): void {
  void enqueueSessionWakeupFire(job).catch((error) => {
    console.error(
      `[SessionWakeups] Persisted wakeup ${job.wakeupId}, but its delayed job failed to enqueue: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}
