import { db, taskMessages, eq, and, isNotNull } from '@roomote/db/server';

export async function getMessageSources(runId: number): Promise<string[]> {
  const rows = await db
    .selectDistinct({ source: taskMessages.source })
    .from(taskMessages)
    .where(and(eq(taskMessages.runId, runId), isNotNull(taskMessages.source)));

  return rows.map((r) => r.source).filter((s): s is string => s !== null);
}
