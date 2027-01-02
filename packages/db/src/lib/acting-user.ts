import { and, eq, isNull, ne, or } from 'drizzle-orm';

import { db } from '../db';
import { taskRuns } from '../schema';

export async function setTrustedRunActingUser(params: {
  runId: number;
  userId: string;
}): Promise<void> {
  await db
    .update(taskRuns)
    .set({ actingUserId: params.userId })
    .where(
      and(
        eq(taskRuns.id, params.runId),
        or(
          isNull(taskRuns.actingUserId),
          ne(taskRuns.actingUserId, params.userId),
        ),
      ),
    );
}

export async function setTrustedRunActingUserOnSuccess(params: {
  runId: number;
  userId: string;
  operation: () => Promise<boolean>;
}): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const [run] = await tx
      .select({ actingUserId: taskRuns.actingUserId })
      .from(taskRuns)
      .where(eq(taskRuns.id, params.runId))
      .for('update');

    if (!run) {
      throw new Error(
        `Run not found while setting trusted actor: ${params.runId}`,
      );
    }

    const succeeded = await params.operation();

    if (!succeeded || run.actingUserId === params.userId) {
      return succeeded;
    }

    await tx
      .update(taskRuns)
      .set({ actingUserId: params.userId })
      .where(eq(taskRuns.id, params.runId));

    return true;
  });
}

export async function compareAndSetTrustedRunActingUser(params: {
  runId: number;
  expectedUserId: string | null;
  nextUserId: string | null;
}): Promise<boolean> {
  if (params.expectedUserId === params.nextUserId) {
    return false;
  }

  const [updated] = await db
    .update(taskRuns)
    .set({ actingUserId: params.nextUserId })
    .where(
      and(
        eq(taskRuns.id, params.runId),
        params.expectedUserId === null
          ? isNull(taskRuns.actingUserId)
          : eq(taskRuns.actingUserId, params.expectedUserId),
      ),
    )
    .returning({ id: taskRuns.id });

  return Boolean(updated);
}
