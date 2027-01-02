import { db, eq, getTaskHumanOwnerUserIds, taskRuns } from '@roomote/db/server';

interface ActorScopedAuthContext {
  userId?: string | null;
  runId?: number;
}

export interface ActorScopedUserContext {
  userId?: string;
}

export async function resolveActorScopedUserContext(
  auth: ActorScopedAuthContext | null | undefined,
): Promise<ActorScopedUserContext> {
  if (!auth) {
    return {};
  }

  const fallback = {
    userId: auth.userId ?? undefined,
  };

  if (!auth.runId) {
    return fallback;
  }

  const taskRun = await db.query.taskRuns.findFirst({
    columns: {
      actingUserId: true,
      taskId: true,
    },
    where: eq(taskRuns.id, auth.runId),
  });

  if (!taskRun) {
    return fallback;
  }

  const liveUserId = taskRun.actingUserId ?? auth.userId ?? undefined;
  if (liveUserId) {
    return { userId: liveUserId };
  }

  const [ownerUserId] = await getTaskHumanOwnerUserIds(db, taskRun.taskId);
  return { userId: ownerUserId };
}
