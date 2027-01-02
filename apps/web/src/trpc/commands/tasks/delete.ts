import {
  db,
  tasks,
  markTaskStartParallelCountsEndedAtForTaskIds,
  getSessionForTask,
  touchSessionActivity,
  taskArtifacts,
  and,
  eq,
  inArray,
  isNull,
  sessions,
  sessionTasks,
  enqueueTaskMemoryRetirements,
} from '@roomote/db/server';

import { deleteArtifactsBatch } from '@/lib/server';

import type { UserAuthSuccess } from '@/types';
import { customAutomationTaskAccess } from '@/lib/server/custom-automation-task-access';

export async function deleteTasksCommand(
  auth: UserAuthSuccess,
  input: { taskIds: string[] },
) {
  const whereConditions = [
    inArray(tasks.id, input.taskIds),
    isNull(tasks.deletedAt),
    customAutomationTaskAccess(auth),
  ];

  const result = await db.transaction(async (tx) => {
    const tasksToDelete = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(...whereConditions));

    if (tasksToDelete.length === 0) {
      return { deletedTasks: [], artifactsDeleted: 0, artifactErrors: 0 };
    }

    const taskIdsToDelete = tasksToDelete.map((t) => t.id);
    const endedAt = new Date();

    const artifactsToDelete = await tx
      .select({
        id: taskArtifacts.id,
        taskId: taskArtifacts.taskId,
        path: taskArtifacts.path,
        version: taskArtifacts.version,
      })
      .from(taskArtifacts)
      .where(inArray(taskArtifacts.taskId, taskIdsToDelete));

    let s3Result = { deleted: 0, errors: 0 };

    if (artifactsToDelete.length > 0) {
      try {
        s3Result = await deleteArtifactsBatch(
          artifactsToDelete.map((artifact) => ({
            taskId: artifact.taskId!,
            artifactId: artifact.id,
            path: artifact.path,
            version: artifact.version,
          })),
        );

        if (s3Result.errors > 0) {
          console.warn(
            `[deleteTasksCommand] S3 deletion had ${s3Result.errors} errors for tasks: ${taskIdsToDelete.join(', ')}`,
          );
        }
      } catch (s3Error) {
        console.error('[deleteTasksCommand] S3 deletion error:', s3Error);
      }
    }

    if (artifactsToDelete.length > 0) {
      await tx
        .delete(taskArtifacts)
        .where(inArray(taskArtifacts.taskId, taskIdsToDelete));
    }

    await markTaskStartParallelCountsEndedAtForTaskIds(tx, {
      taskIds: taskIdsToDelete,
      endedAt,
    });

    await enqueueTaskMemoryRetirements(tx, taskIdsToDelete);

    const deletedTasksResult = await tx
      .update(tasks)
      .set({ deletedAt: endedAt, updatedAt: endedAt })
      .where(and(...whereConditions))
      .returning({ id: tasks.id });

    const affectedSessions = new Map<
      string,
      NonNullable<Awaited<ReturnType<typeof getSessionForTask>>>
    >();
    for (const deletedTask of deletedTasksResult) {
      const session = await getSessionForTask(tx, deletedTask.id);
      if (session) affectedSessions.set(session.id, session);
    }
    for (const session of affectedSessions.values()) {
      await touchSessionActivity(tx, session.id, session.activityAt);

      if (!session.fastConversationId && !session.archivedAt) {
        const [remaining] = await tx
          .select({ taskId: sessionTasks.taskId })
          .from(sessionTasks)
          .innerJoin(tasks, eq(tasks.id, sessionTasks.taskId))
          .where(
            and(
              eq(sessionTasks.sessionId, session.id),
              isNull(tasks.deletedAt),
            ),
          )
          .limit(1);
        if (!remaining) {
          await tx
            .update(sessions)
            .set({ archivedAt: endedAt, updatedAt: endedAt })
            .where(eq(sessions.id, session.id));
        }
      }
    }

    return {
      deletedTasks: deletedTasksResult,
      artifactsDeleted: s3Result.deleted,
      artifactErrors: s3Result.errors,
    };
  });

  return { success: true as const, deletedCount: result.deletedTasks.length };
}
