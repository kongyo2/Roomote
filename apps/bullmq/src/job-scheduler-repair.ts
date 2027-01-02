import type { Queue } from 'bullmq';

const SCHEDULER_PAGE_SIZE = 100;

export async function removeSchedulersWithStaleOffsets(
  queue: Pick<Queue, 'getJobSchedulers' | 'removeJobScheduler'>,
): Promise<string[]> {
  const stale: string[] = [];

  for (let start = 0; ; start += SCHEDULER_PAGE_SIZE) {
    const page = await queue.getJobSchedulers(
      start,
      start + SCHEDULER_PAGE_SIZE - 1,
      true,
    );

    for (const scheduler of page) {
      const every = Number(scheduler.every);
      const offset = Number(scheduler.offset);

      if (every > 0 && Number.isFinite(offset) && offset >= every) {
        stale.push(scheduler.key);
      }
    }

    if (page.length < SCHEDULER_PAGE_SIZE) {
      break;
    }
  }

  for (const key of stale) {
    await queue.removeJobScheduler(key);
  }

  return stale;
}
