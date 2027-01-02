import { inArray, lt } from 'drizzle-orm';

import type { DatabaseOrTransaction } from '../db';
import { webhooks } from '../schema';

const DEFAULT_DELETE_BATCH_SIZE = 5_000;

export interface DeleteExpiredWebhooksOptions {
  olderThan: Date;
  batchSize?: number;
}

export async function deleteExpiredWebhooks(
  database: DatabaseOrTransaction,
  {
    olderThan,
    batchSize = DEFAULT_DELETE_BATCH_SIZE,
  }: DeleteExpiredWebhooksOptions,
): Promise<number> {
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new Error(`batchSize must be a positive integer, got ${batchSize}`);
  }

  let totalDeleted = 0;

  while (true) {
    const expiredBatch = database
      .select({ id: webhooks.id })
      .from(webhooks)
      .where(lt(webhooks.createdAt, olderThan))
      .limit(batchSize);

    const deleted = await database
      .delete(webhooks)
      .where(inArray(webhooks.id, expiredBatch))
      .returning({ id: webhooks.id });

    totalDeleted += deleted.length;

    if (deleted.length < batchSize) {
      return totalDeleted;
    }
  }
}
