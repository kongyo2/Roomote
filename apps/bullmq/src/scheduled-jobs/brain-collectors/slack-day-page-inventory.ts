import {
  callBrainTool,
  extractBrainCorpusPages,
  resolveBrainConnection,
} from '@roomote/sdk/server';
import {
  canonicalizeBrainCollectorItemSlugsAndResetSyncState,
  db,
  deleteBrainSyncStateFamily,
  getBrainSyncState,
  listBrainCollectorItemsBySlugPrefix,
  seedBrainCollectorItems,
  upsertBrainSyncState,
} from '@roomote/db/server';
import { brainNamespacePrefix } from '@roomote/types';

import type {
  CollectorItemUpdate,
  CollectorPage,
  CollectorPageRetirement,
} from './contracts';

const LOG_PREFIX = '[brainCollectors]';

export const SLACK_DAY_PAGE_ITEMS_ID = 'slack-public-channels:day-pages';

const SLACK_DAY_PAGE_TRACKED_LIMIT = 1_000;

function slackTsKey(seconds: string, fraction: string): number {
  return (
    Number(seconds) * 1_000_000 + Number(fraction.padEnd(6, '0').slice(0, 6))
  );
}

type SlackDayPageSlugRange = {
  dayPrefix: string;
  firstKey: number;
  lastKey: number;
};

export function parseSlackDayPageSlug(
  slug: string,
): SlackDayPageSlugRange | null {
  const match = slug
    .toLowerCase()
    .match(
      /^(slack\/[^/]+\/[^/]+\/\d{4}-\d{2}-\d{2}\/)(\d+)-(\d+)-(\d+)-(\d+)$/,
    );

  if (!match) {
    return null;
  }

  const firstKey = slackTsKey(match[2]!, match[3]!);
  const lastKey = slackTsKey(match[4]!, match[5]!);

  return Number.isFinite(firstKey) && Number.isFinite(lastKey)
    ? { dayPrefix: match[1]!, firstKey, lastKey }
    : null;
}

export async function reconcileSlackDayPages(input: {
  pages: CollectorPage[];
  now: Date;
}): Promise<{
  itemUpdates: CollectorItemUpdate[];
  pageRetirements: CollectorPageRetirement[];
}> {
  const itemUpdates = input.pages.map((page) => ({
    collectorId: SLACK_DAY_PAGE_ITEMS_ID,
    itemId: page.slug,
    slug: page.slug,
    lastSeenAt: input.now,
  }));

  const emitted = new Set(input.pages.map((page) => page.slug));
  const coverage = new Map<string, { firstKey: number; lastKey: number }>();

  for (const page of input.pages) {
    const parsed = parseSlackDayPageSlug(page.slug);

    if (!parsed) {
      continue;
    }

    const existing = coverage.get(parsed.dayPrefix);
    coverage.set(parsed.dayPrefix, {
      firstKey: Math.min(
        existing?.firstKey ?? parsed.firstKey,
        parsed.firstKey,
      ),
      lastKey: Math.max(existing?.lastKey ?? parsed.lastKey, parsed.lastKey),
    });
  }

  const pageRetirements: CollectorPageRetirement[] = [];

  for (const [dayPrefix, range] of coverage) {
    const tracked = await listBrainCollectorItemsBySlugPrefix(
      db,
      SLACK_DAY_PAGE_ITEMS_ID,
      dayPrefix,
      SLACK_DAY_PAGE_TRACKED_LIMIT,
    );

    for (const item of tracked) {
      if (emitted.has(item.itemId)) {
        continue;
      }

      const parsed = parseSlackDayPageSlug(item.itemId);

      if (
        !parsed ||
        parsed.firstKey < range.firstKey ||
        parsed.lastKey > range.lastKey
      ) {
        continue;
      }

      pageRetirements.push({
        collectorId: SLACK_DAY_PAGE_ITEMS_ID,
        itemId: item.itemId,
        slug: item.slug,
      });
    }
  }

  return { itemUpdates, pageRetirements };
}

const SUPERSEDED_SLACK_COLLECTOR_IDS = [
  'slack-public-channels:entity-timeline-v2',
];

export async function runSlackDayPageInventoryMaintenance(
  activeCollectorId: string,
): Promise<void> {
  const rewritten = await canonicalizeBrainCollectorItemSlugsAndResetSyncState(
    db,
    SLACK_DAY_PAGE_ITEMS_ID,
    activeCollectorId,
  );

  if (rewritten > 0) {
    console.log(
      `${LOG_PREFIX} canonicalized ${rewritten} slack day-page inventory rows; re-arming the healing replay`,
    );
  }

  for (const collectorId of SUPERSEDED_SLACK_COLLECTOR_IDS) {
    await deleteBrainSyncStateFamily(db, collectorId);
  }
}

const SLACK_DAY_PAGE_CENSUS_STATE_ID = 'slack-public-channels:day-pages:census';
const CENSUS_LISTING_WINDOW = 100;
const CENSUS_MAX_WINDOWS_PER_RUN = 200;
const CENSUS_REQUEST_TIMEOUT_MS = 30_000;

type SlackCensusCursor = {
  after: string | null;
  offset: number;
  lastSlug: string | null;
};

const CENSUS_START: SlackCensusCursor = {
  after: null,
  offset: 0,
  lastSlug: null,
};

function parseCensusCursor(raw: string | null): SlackCensusCursor {
  if (!raw) {
    return CENSUS_START;
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    if (typeof parsed.after !== 'string' && parsed.after !== null) {
      return CENSUS_START;
    }

    return {
      after: (parsed.after as string | null) ?? null,
      offset:
        typeof parsed.offset === 'number' && parsed.offset > 0
          ? Math.floor(parsed.offset)
          : 0,
      lastSlug: typeof parsed.lastSlug === 'string' ? parsed.lastSlug : null,
    };
  } catch {
    return CENSUS_START;
  }
}

export async function isSlackDayPageCensusComplete(): Promise<boolean> {
  const state = await getBrainSyncState(db, SLACK_DAY_PAGE_CENSUS_STATE_ID);

  return Boolean(state?.backfillCompletedAt);
}

export async function runSlackDayPageCensus(): Promise<void> {
  const state = await getBrainSyncState(db, SLACK_DAY_PAGE_CENSUS_STATE_ID);

  if (state?.backfillCompletedAt) {
    return;
  }

  const connection = await resolveBrainConnection('agent');

  if (!connection) {
    console.warn(
      `${LOG_PREFIX} slack day-page census has no read connection; slack collection stays held until one resolves`,
    );
    return;
  }

  let cursor = parseCensusCursor(state?.backfillCursor ?? null);
  let complete = false;
  let partialReason: string | null = null;

  for (let windows = 0; windows < CENSUS_MAX_WINDOWS_PER_RUN; windows++) {
    const overlapping = cursor.offset > 0 && cursor.lastSlug !== null;
    const requestOffset = overlapping ? cursor.offset - 1 : cursor.offset;
    const payloads = await callBrainTool(
      connection,
      'list_pages',
      {
        limit: CENSUS_LISTING_WINDOW,
        sort: 'updated_asc',
        ...(cursor.after ? { updated_after: cursor.after } : {}),
        ...(requestOffset > 0 ? { offset: requestOffset } : {}),
      },
      { timeoutMs: CENSUS_REQUEST_TIMEOUT_MS },
    );
    let listed = extractBrainCorpusPages(payloads);
    const windowFull = listed.length >= CENSUS_LISTING_WINDOW;

    if (overlapping) {
      if (listed[0]?.slug === cursor.lastSlug) {
        listed = listed.slice(1);
      } else {
        cursor = { after: cursor.after, offset: 0, lastSlug: null };
        await upsertBrainSyncState(db, SLACK_DAY_PAGE_CENSUS_STATE_ID, {
          backfillCursor: JSON.stringify(cursor),
        });
        continue;
      }
    }

    const slackPrefix = brainNamespacePrefix('slack');
    const dayPages = listed.filter(
      (page) =>
        page.slug.startsWith(slackPrefix) &&
        parseSlackDayPageSlug(page.slug) !== null,
    );

    await seedBrainCollectorItems(
      db,
      SLACK_DAY_PAGE_ITEMS_ID,
      dayPages.map((page) => ({
        itemId: page.slug,
        slug: page.slug,
        lastSeenAt: new Date(0),
      })),
    );

    if (!windowFull) {
      complete = true;
      break;
    }

    const lastAt = listed.at(-1)?.updatedAt ?? null;
    const earlier = lastAt
      ? listed.filter((page) => page.updatedAt && page.updatedAt < lastAt)
      : [];
    const someEarlier = Boolean(
      lastAt &&
      listed.some(
        (page) =>
          !page.updatedAt || page.updatedAt.getTime() !== lastAt.getTime(),
      ),
    );

    let next: SlackCensusCursor;

    if (!lastAt || (someEarlier && earlier.length === 0)) {
      partialReason = 'listing is not walkable in updated_at order';
      complete = true;
      break;
    } else if (someEarlier) {
      const boundary = earlier.reduce((max, page) =>
        page.updatedAt! > max.updatedAt! ? page : max,
      );
      next = {
        after: boundary.updatedAt!.toISOString(),
        offset: 0,
        lastSlug: null,
      };
    } else {
      next = {
        after: cursor.after,
        offset: cursor.offset + listed.length,
        lastSlug: listed.at(-1)!.slug,
      };
    }

    if (next.after === cursor.after && next.offset === cursor.offset) {
      partialReason = 'listing ignored the pagination cursor';
      complete = true;
      break;
    }

    cursor = next;
    await upsertBrainSyncState(db, SLACK_DAY_PAGE_CENSUS_STATE_ID, {
      backfillCursor: JSON.stringify(cursor),
    });
  }

  if (!complete) {
    return;
  }

  if (partialReason) {
    console.warn(
      `${LOG_PREFIX} slack day-page census: ${partialReason}; completing with a partial inventory`,
    );
  }

  await upsertBrainSyncState(db, SLACK_DAY_PAGE_CENSUS_STATE_ID, {
    backfillCursor: null,
    backfillCompletedAt: new Date(),
  });
  console.log(`${LOG_PREFIX} slack day-page census complete`);
}
