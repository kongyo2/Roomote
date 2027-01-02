import { db, desc, eq, taskRunEvents } from '@roomote/db/server';
import type { UserAuthSuccess } from '@/types';
import { requireTaskReadAccess } from '@/lib/server/custom-automation-task-access';

const MAX_RUN_EVENTS = 500;

export async function getTaskRunEventsCommand(
  auth: UserAuthSuccess,
  input: { taskId: string },
) {
  await requireTaskReadAccess(auth, input.taskId);
  const events = await db
    .select({
      id: taskRunEvents.id,
      runId: taskRunEvents.runId,
      source: taskRunEvents.source,
      eventType: taskRunEvents.eventType,
      message: taskRunEvents.message,
      details: taskRunEvents.details,
      createdAt: taskRunEvents.createdAt,
    })
    .from(taskRunEvents)
    .where(eq(taskRunEvents.taskId, input.taskId))
    .orderBy(desc(taskRunEvents.createdAt))
    .limit(MAX_RUN_EVENTS);

  return { events: events.reverse() };
}
