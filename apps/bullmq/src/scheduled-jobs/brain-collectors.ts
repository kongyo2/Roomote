import {
  db,
  deleteBrainCollectorItems,
  getBrainSyncState,
  upsertBrainCollectorItems,
  upsertBrainSyncState,
} from '@roomote/db/server';

import {
  isBrainNotReady,
  isBrainRateLimited,
  postToBrain,
} from './brain-outbox-drain';
import type {
  BrainCollector,
  BrainConnection,
  BrainRetireSink,
  BrainSink,
  BrainTimelineSink,
  CollectorItemUpdate,
  CollectorPageRetirement,
} from './brain-collectors/contracts';
import {
  appendBrainTimelineEvidence,
  retireBrainPage,
  writeCollectorPages,
} from './brain-collectors/write-pages';
import { githubIssuesCollector } from './brain-collectors/github-issues';
import { discordPublicChannelsCollector } from './brain-collectors/discord-public-channels';
import { granolaMeetingsCollector } from './brain-collectors/granola-meetings';
import { linearIssuesCollector } from './brain-collectors/linear-issues';
import {
  notionPagesCollector,
  notionUsersCollector,
} from './brain-collectors/notion-pages';
import { personIdentitiesCollector } from './brain-collectors/person-identities';
import { ripplingWorkersCollector } from './brain-collectors/rippling-workers';
import { slackPersonDirectoryCollector } from './brain-collectors/slack-directory';
import { slackPublicChannelsCollector } from './brain-collectors/slack-public-channels';

const LOG_PREFIX = '[brainCollectors]';

type BrainCollectorRunResult = {
  backfillProgressed: boolean;
  interrupted: boolean;
  historicalPendingCollectorIds: string[];
};

async function persistCollectorItemUpdates(
  updates: CollectorItemUpdate[],
): Promise<void> {
  const byCollector = new Map<string, CollectorItemUpdate[]>();
  for (const update of updates) {
    const existing = byCollector.get(update.collectorId) ?? [];
    existing.push(update);
    byCollector.set(update.collectorId, existing);
  }

  for (const [collectorId, items] of byCollector) {
    await upsertBrainCollectorItems(db, collectorId, items);
  }
}

async function retireCollectorPages(
  retirements: CollectorPageRetirement[],
  connection: BrainConnection,
  retireSink: BrainRetireSink,
): Promise<void> {
  for (const retirement of retirements) {
    await retireSink(retirement.slug, connection);
    await deleteBrainCollectorItems(db, retirement.collectorId, [
      retirement.itemId,
    ]);
  }
}

const MAX_PAGES_PER_COLLECTOR_PER_PASS = 100;

const MAX_BACKFILL_PAGES_PER_COLLECTOR_PER_PASS = 100;

const MAX_BACKFILL_STEPS_PER_COLLECTOR_PER_PASS = 25;

export async function runBrainCollectors(
  connection: BrainConnection,
  options: {
    sink?: BrainSink;
    timelineSink?: BrainTimelineSink;
    retireSink?: BrainRetireSink;
    collectors?: BrainCollector[];
    includeIncremental?: boolean;
    continueCollectorIds?: string[];
  } = {},
): Promise<BrainCollectorRunResult> {
  const sink = options.sink ?? postToBrain;
  const timelineSink = options.timelineSink ?? appendBrainTimelineEvidence;
  const retireSink = options.retireSink ?? retireBrainPage;
  const collectors = options.collectors ?? BRAIN_COLLECTORS;
  const includeIncremental = options.includeIncremental ?? true;
  const continueIds = new Set(options.continueCollectorIds ?? []);
  const historicalPendingCollectorIds: string[] = [];
  let backfillProgressed = false;

  for (const collector of collectors) {
    try {
      if (!(await collector.isEnabled())) {
        continue;
      }

      const state = await getBrainSyncState(db, collector.id);

      if (includeIncremental || continueIds.has(collector.id)) {
        const {
          pages,
          nextSince,
          stateUpdates = [],
          itemUpdates = [],
          itemDeletes = [],
          pageRetirements = [],
          historicalPending = false,
        } = await collector.collect({
          since: state?.watermark ?? null,
          now: new Date(),
          limit: MAX_PAGES_PER_COLLECTOR_PER_PASS,
        });
        const overshot = pages.length > MAX_PAGES_PER_COLLECTOR_PER_PASS;
        const capped = pages.slice(0, MAX_PAGES_PER_COLLECTOR_PER_PASS);

        await writeCollectorPages({
          pages: capped,
          connection,
          sink,
          timelineSink,
        });

        if (overshot) {
          console.warn(
            `${LOG_PREFIX} ${collector.id} returned ${pages.length} pages over a limit of ${MAX_PAGES_PER_COLLECTOR_PER_PASS}; holding its watermark so the remainder is re-collected`,
          );
        }

        if (!overshot) {
          await retireCollectorPages(pageRetirements, connection, retireSink);

          if (nextSince) {
            await upsertBrainSyncState(db, collector.id, {
              watermark: nextSince,
            });
          }

          await persistCollectorItemUpdates(itemUpdates);
          for (const deletion of itemDeletes) {
            await deleteBrainCollectorItems(
              db,
              deletion.collectorId,
              deletion.itemIds,
            );
          }
          for (const update of stateUpdates) {
            await upsertBrainSyncState(db, update.collectorId, {
              ...(update.watermark !== undefined
                ? { watermark: update.watermark }
                : {}),
              ...(update.cursor !== undefined
                ? { backfillCursor: update.cursor }
                : {}),
              ...(update.backfillCompletedAt !== undefined
                ? { backfillCompletedAt: update.backfillCompletedAt }
                : {}),
            });
          }
        }

        if (historicalPending && !overshot) {
          historicalPendingCollectorIds.push(collector.id);
        }

        if (capped.length > 0) {
          console.log(
            `${LOG_PREFIX} ${collector.id} ingested ${capped.length} pages`,
          );
        }
      }

      const backfill = collector.backfill?.bind(collector);

      if (backfill && !state?.backfillCompletedAt) {
        backfillProgressed =
          (await drainCollectorBackfill({
            collectorId: collector.id,
            backfill,
            startCursor: state?.backfillCursor ?? null,
            connection,
            sink,
            timelineSink,
            retireSink,
          })) || backfillProgressed;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (isBrainRateLimited(error) || isBrainNotReady(error)) {
        console.log(
          `${LOG_PREFIX} brain unavailable during ${collector.id} (${
            isBrainRateLimited(error) ? 'rate limited' : 'cannot embed'
          }); ending collector pass until next tick`,
        );
        return {
          backfillProgressed,
          interrupted: true,
          historicalPendingCollectorIds,
        };
      }

      console.warn(
        `${LOG_PREFIX} collector ${collector.id} (${collector.displayName}) failed: ${message}`,
      );
    }
  }

  return {
    backfillProgressed,
    interrupted: false,
    historicalPendingCollectorIds,
  };
}

async function drainCollectorBackfill(input: {
  collectorId: string;
  backfill: NonNullable<BrainCollector['backfill']>;
  startCursor: string | null;
  connection: BrainConnection;
  sink: BrainSink;
  timelineSink: BrainTimelineSink;
  retireSink: BrainRetireSink;
}): Promise<boolean> {
  const {
    collectorId,
    backfill,
    startCursor,
    connection,
    sink,
    timelineSink,
    retireSink,
  } = input;
  let cursor = startCursor;
  let budget = MAX_BACKFILL_PAGES_PER_COLLECTOR_PER_PASS;
  let steps = 0;
  let ingested = 0;

  while (budget > 0 && steps < MAX_BACKFILL_STEPS_PER_COLLECTOR_PER_PASS) {
    steps++;
    const step = await backfill({ cursor, limit: budget });

    await writeCollectorPages({
      pages: step.pages,
      connection,
      sink,
      timelineSink,
    });

    await persistCollectorItemUpdates(step.itemUpdates ?? []);
    await retireCollectorPages(
      step.pageRetirements ?? [],
      connection,
      retireSink,
    );
    for (const update of step.stateUpdates ?? []) {
      await upsertBrainSyncState(db, update.collectorId, {
        ...(update.watermark !== undefined
          ? { watermark: update.watermark }
          : {}),
        ...(update.cursor !== undefined
          ? { backfillCursor: update.cursor }
          : {}),
        ...(update.backfillCompletedAt !== undefined
          ? { backfillCompletedAt: update.backfillCompletedAt }
          : {}),
      });
    }

    budget -= step.pages.length;
    ingested += step.pages.length;

    if (step.done) {
      await upsertBrainSyncState(db, collectorId, {
        backfillCursor: step.nextCursor,
        backfillCompletedAt: new Date(),
      });
      console.log(
        `${LOG_PREFIX} ${collectorId} deep backfill complete (${ingested} pages this pass)`,
      );
      return true;
    }

    const progressed = step.nextCursor !== cursor || step.pages.length > 0;

    await upsertBrainSyncState(db, collectorId, {
      backfillCursor: step.nextCursor,
    });
    cursor = step.nextCursor;

    if (!progressed) {
      return steps > 1 || ingested > 0;
    }
  }

  if (ingested > 0) {
    console.log(
      `${LOG_PREFIX} ${collectorId} backfilled ${ingested} pages; resuming next pass`,
    );
  }

  return cursor !== startCursor || ingested > 0;
}

const BRAIN_COLLECTORS: BrainCollector[] = [
  slackPersonDirectoryCollector,
  personIdentitiesCollector,
  ripplingWorkersCollector,
  slackPublicChannelsCollector,
  discordPublicChannelsCollector,
  notionUsersCollector,
  notionPagesCollector,
  granolaMeetingsCollector,
  githubIssuesCollector,
  linearIssuesCollector,
];
