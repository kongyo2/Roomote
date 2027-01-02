import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  lt,
  lte,
  max,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import {
  BRAIN_COLLECTOR_IDS,
  MISSING_MEMORY_EVENT_COUNT_CAP,
  RunStatus,
} from '@roomote/types';

import { type DatabaseOrTransaction } from '../db';
import {
  brainCollectorItems,
  brainMemoryEvents,
  brainSyncState,
  taskRuns,
  tasks,
  users,
} from '../schema';
import { runInTransactionIfAvailable } from './transaction-utils';
import { createMemoryOutboxLifecycle } from './memory-outbox-lifecycle';
import { isVisibleTask } from './tasks';

export type BrainSyncStateRow = typeof brainSyncState.$inferSelect;
export type BrainCollectorItemRow = typeof brainCollectorItems.$inferSelect;

export type RecentUserTaskMemoryRun = {
  taskId: string;
  runId: number;
  completedAt: Date | null;
  memoryRevision: number;
};

function eligibleUserTaskMemoryConditions() {
  return [
    eq(brainMemoryEvents.status, 'done'),
    eq(taskRuns.status, RunStatus.Completed),
    eq(tasks.initiatorKind, 'user'),
    ne(tasks.surface, 'system'),
    isVisibleTask(),
  ];
}

const recentUserTaskMemorySelection = {
  taskId: tasks.id,
  runId: taskRuns.id,
  completedAt: taskRuns.completedAt,
  memoryRevision: brainMemoryEvents.revision,
};

export async function listRecentUserTaskMemoryRuns(
  database: DatabaseOrTransaction,
  input: { userId: string; limit: number },
): Promise<RecentUserTaskMemoryRun[]> {
  return database
    .select(recentUserTaskMemorySelection)
    .from(brainMemoryEvents)
    .innerJoin(taskRuns, eq(taskRuns.id, brainMemoryEvents.runId))
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        ...eligibleUserTaskMemoryConditions(),
        eq(tasks.initiatorUserId, input.userId),
      ),
    )
    .orderBy(desc(taskRuns.completedAt), desc(taskRuns.id))
    .limit(input.limit);
}

export async function listEligibleUserTaskMemoryRuns(
  database: DatabaseOrTransaction,
  input: { userId: string; runIds: number[] },
): Promise<RecentUserTaskMemoryRun[]> {
  if (input.runIds.length === 0) {
    return [];
  }

  return database
    .select(recentUserTaskMemorySelection)
    .from(brainMemoryEvents)
    .innerJoin(taskRuns, eq(taskRuns.id, brainMemoryEvents.runId))
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        ...eligibleUserTaskMemoryConditions(),
        eq(tasks.initiatorUserId, input.userId),
        inArray(taskRuns.id, input.runIds),
      ),
    );
}

export async function findHomeComposerPrecomputeUserForRun(
  database: DatabaseOrTransaction,
  runId: number,
): Promise<string | null> {
  const [row] = await database
    .select({ userId: tasks.initiatorUserId })
    .from(brainMemoryEvents)
    .innerJoin(taskRuns, eq(taskRuns.id, brainMemoryEvents.runId))
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .innerJoin(users, eq(users.id, tasks.initiatorUserId))
    .where(and(...eligibleUserTaskMemoryConditions(), eq(taskRuns.id, runId)))
    .limit(1);

  return row?.userId ?? null;
}

export async function upsertBrainCollectorItems(
  database: DatabaseOrTransaction,
  collectorId: string,
  items: Array<{ itemId: string; slug: string; lastSeenAt: Date }>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }

  await database
    .insert(brainCollectorItems)
    .values(items.map((item) => ({ collectorId, ...item })))
    .onConflictDoUpdate({
      target: [brainCollectorItems.collectorId, brainCollectorItems.itemId],
      set: {
        slug: sql`excluded.slug`,
        lastSeenAt: sql`excluded.last_seen_at`,
        updatedAt: sql`now()`,
      },
    });
}

export async function canonicalizeBrainCollectorItemSlugs(
  database: DatabaseOrTransaction,
  collectorId: string,
): Promise<number> {
  const mixedCase = and(
    eq(brainCollectorItems.collectorId, collectorId),
    sql`${brainCollectorItems.itemId} <> lower(${brainCollectorItems.itemId})`,
  );
  const [row] = await database
    .select({ mixed: count() })
    .from(brainCollectorItems)
    .where(mixedCase);
  const mixed = row?.mixed ?? 0;

  if (mixed === 0) {
    return 0;
  }

  await database.execute(sql`
    INSERT INTO ${brainCollectorItems} (collector_id, item_id, slug, last_seen_at)
    SELECT collector_id, lower(item_id), lower(item_id), max(last_seen_at)
    FROM ${brainCollectorItems}
    WHERE collector_id = ${collectorId} AND item_id <> lower(item_id)
    GROUP BY collector_id, lower(item_id)
    ON CONFLICT (collector_id, item_id) DO UPDATE SET
      last_seen_at = GREATEST(${brainCollectorItems}.last_seen_at, excluded.last_seen_at),
      updated_at = now()
  `);
  await database.delete(brainCollectorItems).where(mixedCase);

  return mixed;
}

export async function canonicalizeBrainCollectorItemSlugsAndResetSyncState(
  database: DatabaseOrTransaction,
  collectorId: string,
  syncStateCollectorId: string,
): Promise<number> {
  return runInTransactionIfAvailable(database, async (tx) => {
    const rewritten = await canonicalizeBrainCollectorItemSlugs(
      tx,
      collectorId,
    );

    if (rewritten > 0) {
      await upsertBrainSyncState(tx, syncStateCollectorId, {
        backfillCursor: null,
        backfillCompletedAt: null,
      });
    }

    return rewritten;
  });
}

export async function deleteBrainSyncStateFamily(
  database: DatabaseOrTransaction,
  collectorId: string,
): Promise<void> {
  await database
    .delete(brainSyncState)
    .where(
      sql`${brainSyncState.collectorId} = ${collectorId} OR ${brainSyncState.collectorId} LIKE ${`${collectorId.replace(/[\\%_]/g, (ch) => `\\${ch}`)}:%`}`,
    );
}

export async function renameBrainSyncStateFamilyPrefix(
  database: DatabaseOrTransaction,
  fromCollectorId: string,
  toCollectorId: string,
): Promise<void> {
  const likePrefix = `${fromCollectorId.replace(/[\\%_]/g, (ch) => `\\${ch}`)}:%`;

  await database.execute(sql`
    INSERT INTO ${brainSyncState} (collector_id, watermark, backfill_cursor, backfill_completed_at)
    SELECT ${toCollectorId} || substr(collector_id, ${fromCollectorId.length + 1}),
      watermark, backfill_cursor, backfill_completed_at
    FROM ${brainSyncState}
    WHERE collector_id LIKE ${likePrefix}
    ON CONFLICT (collector_id) DO NOTHING
  `);
  await database
    .delete(brainSyncState)
    .where(like(brainSyncState.collectorId, likePrefix));
}

export async function seedBrainCollectorItems(
  database: DatabaseOrTransaction,
  collectorId: string,
  items: Array<{ itemId: string; slug: string; lastSeenAt: Date }>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }

  await database
    .insert(brainCollectorItems)
    .values(items.map((item) => ({ collectorId, ...item })))
    .onConflictDoNothing({
      target: [brainCollectorItems.collectorId, brainCollectorItems.itemId],
    });
}

export async function listBrainCollectorItemsBySlugPrefix(
  database: DatabaseOrTransaction,
  collectorId: string,
  slugPrefix: string,
  limit: number,
): Promise<BrainCollectorItemRow[]> {
  const literalPrefix = slugPrefix.replace(/[\\%_]/g, (char) => `\\${char}`);

  return database
    .select()
    .from(brainCollectorItems)
    .where(
      and(
        eq(brainCollectorItems.collectorId, collectorId),
        like(brainCollectorItems.itemId, `${literalPrefix}%`),
      ),
    )
    .orderBy(brainCollectorItems.itemId)
    .limit(limit);
}

export async function listBrainCollectorItemsBefore(
  database: DatabaseOrTransaction,
  collectorId: string,
  before: Date,
  limit: number,
): Promise<BrainCollectorItemRow[]> {
  return database
    .select()
    .from(brainCollectorItems)
    .where(
      and(
        eq(brainCollectorItems.collectorId, collectorId),
        lt(brainCollectorItems.lastSeenAt, before),
      ),
    )
    .orderBy(brainCollectorItems.itemId)
    .limit(limit);
}

export async function listBrainCollectorItemsAfter(
  database: DatabaseOrTransaction,
  collectorId: string,
  afterItemId: string,
  limit: number,
): Promise<BrainCollectorItemRow[]> {
  return database
    .select()
    .from(brainCollectorItems)
    .where(
      and(
        eq(brainCollectorItems.collectorId, collectorId),
        gt(brainCollectorItems.itemId, afterItemId),
      ),
    )
    .orderBy(brainCollectorItems.itemId)
    .limit(limit);
}

export async function listBrainCollectorItems(
  database: DatabaseOrTransaction,
  collectorId: string,
  limit: number,
): Promise<BrainCollectorItemRow[]> {
  return database
    .select()
    .from(brainCollectorItems)
    .where(eq(brainCollectorItems.collectorId, collectorId))
    .orderBy(brainCollectorItems.itemId)
    .limit(limit);
}

export async function deleteBrainCollectorItems(
  database: DatabaseOrTransaction,
  collectorId: string,
  itemIds: string[],
): Promise<void> {
  if (itemIds.length === 0) {
    return;
  }

  await database
    .delete(brainCollectorItems)
    .where(
      and(
        eq(brainCollectorItems.collectorId, collectorId),
        inArray(brainCollectorItems.itemId, itemIds),
      ),
    );
}

export async function getBrainSyncState(
  database: DatabaseOrTransaction,
  collectorId: string,
): Promise<BrainSyncStateRow | null> {
  const rows = await database
    .select()
    .from(brainSyncState)
    .where(eq(brainSyncState.collectorId, collectorId))
    .limit(1);

  return rows[0] ?? null;
}

export async function upsertBrainSyncState(
  database: DatabaseOrTransaction,
  collectorId: string,
  patch: {
    watermark?: Date | null;
    backfillCursor?: string | null;
    backfillCompletedAt?: Date | null;
  },
): Promise<void> {
  await database
    .insert(brainSyncState)
    .values({ collectorId, ...patch })
    .onConflictDoUpdate({
      target: brainSyncState.collectorId,
      set: { ...patch, updatedAt: sql`now()` },
    });
}

export async function resetBrainIngestionState(
  database: DatabaseOrTransaction,
): Promise<void> {
  await database.execute(sql`
    WITH reset_collector_items AS (
      DELETE FROM ${brainCollectorItems}
      RETURNING 1
    ), reset_sync_state AS (
      DELETE FROM ${brainSyncState}
      RETURNING 1
    ), skip_ineligible_tasks AS (
      UPDATE ${brainMemoryEvents} AS private_event
      SET status = 'skipped', agent_summary = NULL,
        last_error = CASE WHEN private_task.deleted_at IS NOT NULL THEN 'task deleted' ELSE 'private task' END,
        processed_at = now(), updated_at = now()
      FROM ${taskRuns} AS private_run
      JOIN ${tasks} AS private_task ON private_task.id = private_run.task_id
      WHERE private_event.run_id = private_run.id
        AND (private_task.privacy = 'private' OR private_task.deleted_at IS NOT NULL)
      RETURNING 1
    )
    UPDATE ${brainMemoryEvents} AS event
    SET
      status = 'pending',
      attempts = 0,
      last_error = NULL,
      processed_at = NULL,
      updated_at = now()
    FROM ${taskRuns} AS run
    JOIN ${tasks} AS task ON task.id = run.task_id
    WHERE event.run_id = run.id
      AND run.status = 'completed'
      AND task.privacy = 'shared'
      AND task.deleted_at IS NULL
  `);
}

export type BrainMemoryEventRow = typeof brainMemoryEvents.$inferSelect;

const brainMemoryOutboxLifecycle =
  createMemoryOutboxLifecycle<BrainMemoryEventRow>(brainMemoryEvents);

async function getTaskRunBrainIneligibilityReason(
  database: DatabaseOrTransaction,
  runId: number,
): Promise<'private task' | 'task deleted' | null> {
  const [row] = await database
    .select({ privacy: tasks.privacy, deletedAt: tasks.deletedAt })
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(eq(taskRuns.id, runId))
    .limit(1);

  if (row?.deletedAt) return 'task deleted';
  return row?.privacy === 'shared' ? null : 'private task';
}

export async function isTaskRunSharedBrainEligible(
  database: DatabaseOrTransaction,
  runId: number,
): Promise<boolean> {
  return (await getTaskRunBrainIneligibilityReason(database, runId)) === null;
}

export async function maybeEnqueueBrainMemoryEvent(
  tx: DatabaseOrTransaction,
  runId: number,
): Promise<void> {
  const ineligibilityReason = await getTaskRunBrainIneligibilityReason(
    tx,
    runId,
  );
  if (ineligibilityReason) {
    await tx
      .insert(brainMemoryEvents)
      .values({
        runId,
        status: 'skipped',
        lastError: ineligibilityReason,
        processedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: brainMemoryEvents.runId,
        set: {
          status: 'skipped',
          agentSummary: null,
          lastError: ineligibilityReason,
          processedAt: new Date(),
          updatedAt: new Date(),
        },
      });
    return;
  }
  await tx
    .insert(brainMemoryEvents)
    .values({ runId })
    .onConflictDoNothing({ target: brainMemoryEvents.runId });
}

export async function saveBrainAgentSummary(
  database: DatabaseOrTransaction,
  runId: number,
  agentSummary: string,
): Promise<void> {
  if (!(await isTaskRunSharedBrainEligible(database, runId))) {
    await maybeEnqueueBrainMemoryEvent(database, runId);
    return;
  }
  await database
    .insert(brainMemoryEvents)
    .values({ runId, agentSummary })
    .onConflictDoUpdate({
      target: brainMemoryEvents.runId,
      set: {
        agentSummary,
        revision: sql`${brainMemoryEvents.revision} + 1`,
        status: sql`case when ${brainMemoryEvents.status} = 'processing' then 'processing' else 'pending' end`,
        attempts: sql`case when ${brainMemoryEvents.status} = 'processing' then ${brainMemoryEvents.attempts} else 0 end`,
        lastError: null,
        updatedAt: sql`now()`,
      },
    });
}

export async function getBrainMemorySummary(
  database: DatabaseOrTransaction,
  runId: number,
): Promise<string | null> {
  const [row] = await database
    .select({ agentSummary: brainMemoryEvents.agentSummary })
    .from(brainMemoryEvents)
    .where(eq(brainMemoryEvents.runId, runId))
    .limit(1);
  return row?.agentSummary ?? null;
}

export async function saveBrainDistilledSummary(
  database: DatabaseOrTransaction,
  runId: number,
  summary: string,
  previous: string | null,
  options: { requeue: boolean },
): Promise<boolean> {
  if (!(await isTaskRunSharedBrainEligible(database, runId))) {
    return false;
  }

  const updated = await database
    .update(brainMemoryEvents)
    .set({
      agentSummary: summary,
      updatedAt: sql`now()`,
      ...(options.requeue
        ? {
            revision: sql`${brainMemoryEvents.revision} + 1`,
            status: sql`case when ${brainMemoryEvents.status} = 'processing' then 'processing' else 'pending' end`,
            attempts: sql`case when ${brainMemoryEvents.status} = 'processing' then ${brainMemoryEvents.attempts} else 0 end`,
            lastError: null,
          }
        : {}),
    })
    .where(
      and(
        eq(brainMemoryEvents.runId, runId),
        previous === null
          ? isNull(brainMemoryEvents.agentSummary)
          : eq(brainMemoryEvents.agentSummary, previous),
      ),
    )
    .returning({ id: brainMemoryEvents.id });

  if (updated.length > 0 || previous !== null) {
    return updated.length > 0;
  }

  const inserted = await database
    .insert(brainMemoryEvents)
    .values({ runId, agentSummary: summary })
    .onConflictDoNothing({ target: brainMemoryEvents.runId })
    .returning({ id: brainMemoryEvents.id });
  return inserted.length > 0;
}

export async function requeueBrainMemoryEventsForTasks(
  database: DatabaseOrTransaction,
  taskIds: string[],
): Promise<number> {
  if (taskIds.length === 0) {
    return 0;
  }

  await database.execute(sql`UPDATE ${brainMemoryEvents} AS event
    SET status = 'skipped', agent_summary = NULL,
      last_error = CASE WHEN task.deleted_at IS NOT NULL THEN 'task deleted' ELSE 'private task' END,
      processed_at = now(), updated_at = now()
    FROM ${taskRuns} AS run
    JOIN ${tasks} AS task ON task.id = run.task_id
    WHERE event.run_id = run.id
      AND task.id IN (${sql.join(
        taskIds.map((taskId) => sql`${taskId}`),
        sql`, `,
      )})
      AND (task.privacy = 'private' OR task.deleted_at IS NOT NULL)`);

  const rows = (await database.execute(
    sql`INSERT INTO ${brainMemoryEvents} (run_id)
        SELECT run.id FROM ${taskRuns} AS run
        JOIN ${tasks} AS task ON task.id = run.task_id
        WHERE run.task_id IN (${sql.join(
          taskIds.map((taskId) => sql`${taskId}`),
          sql`, `,
        )}) AND run.status = ${RunStatus.Completed}
          AND task.privacy = 'shared'
          AND task.deleted_at IS NULL
        ON CONFLICT (run_id) DO UPDATE SET
          revision = ${brainMemoryEvents}.revision + 1,
          status = CASE WHEN ${brainMemoryEvents}.status = 'processing' THEN 'processing' ELSE 'pending' END,
          attempts = CASE WHEN ${brainMemoryEvents}.status = 'processing' THEN ${brainMemoryEvents}.attempts ELSE 0 END,
          last_error = NULL,
          updated_at = now()
        RETURNING id`,
  )) as unknown as Array<{ id: string }>;

  return rows.length;
}

export async function backfillBrainMemoryEvents(
  database: DatabaseOrTransaction,
  options: { requeueLinkable?: { completedAfter: Date } } = {},
): Promise<number> {
  const requeued = options.requeueLinkable
    ? ((await database.execute(
        sql`UPDATE ${brainMemoryEvents} AS event
            SET status = 'pending', attempts = 0, last_error = NULL, updated_at = now()
            FROM ${taskRuns} AS run
            JOIN ${tasks} AS task ON task.id = run.task_id
            WHERE event.run_id = run.id
              AND event.status = 'done'
              AND run.status = 'completed'
              AND run.completed_at > ${options.requeueLinkable.completedAfter.toISOString()}::timestamptz
              AND task.workflow = 'standard'
              AND task.initiator_user_id IS NOT NULL
              AND task.privacy = 'shared'
              AND task.deleted_at IS NULL
            RETURNING event.id`,
      )) as unknown as Array<{ id: string }>)
    : [];
  const rows = (await database.execute(
    sql`INSERT INTO ${brainMemoryEvents} (run_id)
        SELECT run.id FROM ${taskRuns} AS run
        JOIN ${tasks} AS task ON task.id = run.task_id
        WHERE run.status = 'completed'
          AND task.privacy = 'shared'
          AND task.deleted_at IS NULL
        ON CONFLICT (run_id) DO NOTHING
        RETURNING id`,
  )) as unknown as Array<{ id: string }>;

  return requeued.length + rows.length;
}

const PROCESSING_RECLAIM_INTERVAL = '15 minutes';

export async function claimPendingBrainMemoryEvents(
  database: DatabaseOrTransaction,
  limit: number,
): Promise<BrainMemoryEventRow[]> {
  return brainMemoryOutboxLifecycle.claim(
    database,
    sql`
        SELECT event.id
        FROM ${brainMemoryEvents} AS event
        LEFT JOIN ${taskRuns} AS run ON run.id = event.run_id
        WHERE event.status = 'pending'
           OR (
             event.status = 'processing'
             AND event.updated_at < now() - ${sql.raw(`interval '${PROCESSING_RECLAIM_INTERVAL}'`)}
           )
        ORDER BY run.completed_at DESC NULLS LAST, event.run_id DESC
        LIMIT ${limit}
        FOR UPDATE OF event SKIP LOCKED
    `,
  );
}

export async function releaseBrainMemoryEvents(
  database: DatabaseOrTransaction,
  ids: string[],
): Promise<void> {
  await brainMemoryOutboxLifecycle.release(database, ids);
}

export type BrainMemoryEventStatus = BrainMemoryEventRow['status'];

export type BrainMemoryEventSummary = {
  byStatus: Record<BrainMemoryEventStatus, number>;
  lastProcessedAt: Date | null;
  lastError: string | null;
  historicalCompletedRunsWithoutEvent: number;
  recentCompletedRunsWithoutEvent: number;
};

const EMPTY_MEMORY_EVENT_STATUS_COUNTS: Record<BrainMemoryEventStatus, number> =
  {
    pending: 0,
    processing: 0,
    done: 0,
    skipped: 0,
    failed: 0,
  };

export async function getBrainMemoryEventSummary(
  database: DatabaseOrTransaction,
): Promise<BrainMemoryEventSummary> {
  const taskMemoryState = await getBrainSyncState(
    database,
    BRAIN_COLLECTOR_IDS.taskMemories,
  );
  const historyCutoff = taskMemoryState?.backfillCompletedAt ?? null;
  const missingEvent = sql`NOT EXISTS (
    SELECT 1 FROM ${brainMemoryEvents}
    WHERE ${brainMemoryEvents.runId} = ${taskRuns.id}
  )`;
  const sharedTask = sql`EXISTS (
    SELECT 1 FROM ${tasks}
    WHERE ${tasks.id} = ${taskRuns.taskId}
      AND ${tasks.privacy} = 'shared'
      AND ${tasks.deletedAt} IS NULL
  )`;
  const [
    statusRows,
    processedRow,
    failureRow,
    historicalMissingRows,
    recentMissingRows,
  ] = await Promise.all([
    database
      .select({
        status: brainMemoryEvents.status,
        total: count(),
      })
      .from(brainMemoryEvents)
      .groupBy(brainMemoryEvents.status),
    database
      .select({ lastProcessedAt: max(brainMemoryEvents.processedAt) })
      .from(brainMemoryEvents),
    database
      .select({ lastError: brainMemoryEvents.lastError })
      .from(brainMemoryEvents)
      .where(eq(brainMemoryEvents.status, 'failed'))
      .orderBy(desc(brainMemoryEvents.updatedAt))
      .limit(1),
    database
      .select({ id: taskRuns.id })
      .from(taskRuns)
      .where(
        and(
          eq(taskRuns.status, RunStatus.Completed),
          sharedTask,
          missingEvent,
          historyCutoff
            ? or(
                isNull(taskRuns.completedAt),
                lte(taskRuns.completedAt, historyCutoff),
              )
            : undefined,
        ),
      )
      .limit(MISSING_MEMORY_EVENT_COUNT_CAP),
    historyCutoff
      ? database
          .select({ id: taskRuns.id })
          .from(taskRuns)
          .where(
            and(
              eq(taskRuns.status, RunStatus.Completed),
              sharedTask,
              gt(taskRuns.completedAt, historyCutoff),
              missingEvent,
            ),
          )
          .limit(MISSING_MEMORY_EVENT_COUNT_CAP)
      : Promise.resolve([]),
  ]);

  const byStatus = { ...EMPTY_MEMORY_EVENT_STATUS_COUNTS };

  for (const row of statusRows) {
    byStatus[row.status] = row.total;
  }

  return {
    byStatus,
    lastProcessedAt: processedRow[0]?.lastProcessedAt ?? null,
    lastError: failureRow[0]?.lastError ?? null,
    historicalCompletedRunsWithoutEvent: historicalMissingRows.length,
    recentCompletedRunsWithoutEvent: recentMissingRows.length,
  };
}

export async function requeueFailedBrainMemoryEvents(
  database: DatabaseOrTransaction,
): Promise<number> {
  const rows = (await database.execute(sql`
    UPDATE ${brainMemoryEvents} AS event
    SET status = 'pending', attempts = 0, last_error = NULL, updated_at = now()
    FROM ${taskRuns} AS run
    JOIN ${tasks} AS task ON task.id = run.task_id
    WHERE event.run_id = run.id
      AND event.status = 'failed'
      AND task.privacy = 'shared'
      AND task.deleted_at IS NULL
    RETURNING event.id
  `)) as unknown as Array<{ id: string }>;

  return rows.length;
}

export async function listBrainSyncStates(
  database: DatabaseOrTransaction,
): Promise<BrainSyncStateRow[]> {
  return database
    .select()
    .from(brainSyncState)
    .orderBy(brainSyncState.collectorId);
}

export async function countBrainCollectorItemsByCollector(
  database: DatabaseOrTransaction,
): Promise<Array<{ collectorId: string; items: number }>> {
  return database
    .select({
      collectorId: brainCollectorItems.collectorId,
      items: count(),
    })
    .from(brainCollectorItems)
    .groupBy(brainCollectorItems.collectorId);
}

export async function markBrainMemoryEvent(
  database: DatabaseOrTransaction,
  id: string,
  status: 'pending' | 'skipped',
  lastError?: string,
): Promise<void> {
  await brainMemoryOutboxLifecycle.mark(database, id, status, lastError);
}

export async function settleBrainMemoryEvent(
  database: DatabaseOrTransaction,
  id: string,
  claimedRevision: number,
  outcome: 'done' | 'failed',
  lastError?: string,
): Promise<'settled' | 'superseded'> {
  return brainMemoryOutboxLifecycle.settle(
    database,
    id,
    claimedRevision,
    outcome,
    lastError,
  );
}
