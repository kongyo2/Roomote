import { getRedis } from '@roomote/redis';
import {
  db,
  listRecentUserTaskMemoryRuns,
  type RecentUserTaskMemoryRun,
} from '@roomote/db/server';
import { brainNamespacePrefix } from '@roomote/types';

import { resolveBrainConnection } from './brain-clients';
import { callBrainTool } from './brain-mcp';

const CORPUS_REQUEST_TIMEOUT_MS = 8_000;

export type BrainCorpusPage = {
  slug: string;
  title: string | null;
  updatedAt: Date | null;
};

export type BrainCorpusSnapshot = {
  pages: BrainCorpusPage[];
};

export type RecentBrainTaskMemory = BrainCorpusPage & {
  content: string;
};

export type RecentBrainTaskMemoryRef = RecentUserTaskMemoryRun;

function toDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const parsed = new Date(value);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toCorpusPage(entry: unknown): BrainCorpusPage | null {
  if (typeof entry === 'string') {
    return entry.trim()
      ? { slug: entry.trim(), title: null, updatedAt: null }
      : null;
  }

  if (typeof entry !== 'object' || entry === null) {
    return null;
  }

  const record = entry as Record<string, unknown>;
  const slug = typeof record.slug === 'string' ? record.slug.trim() : '';

  if (!slug) {
    return null;
  }

  const title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.trim()
      : null;

  return {
    slug,
    title,
    updatedAt:
      toDate(record.updated_at) ??
      toDate(record.modified_at) ??
      toDate(record.effective_date) ??
      null,
  };
}

export function extractBrainCorpusPages(
  payloads: unknown[],
): BrainCorpusPage[] {
  const pages = new Map<string, BrainCorpusPage>();

  const absorb = (entries: unknown[]) => {
    for (const entry of entries) {
      const page = toCorpusPage(entry);

      if (page && !pages.has(page.slug)) {
        pages.set(page.slug, page);
      }
    }
  };

  for (const payload of payloads) {
    if (Array.isArray(payload)) {
      absorb(payload);
      continue;
    }

    if (typeof payload === 'string') {
      absorb(payload.split('\n').map((line) => line.trim()));
      continue;
    }

    if (typeof payload === 'object' && payload !== null) {
      for (const key of ['pages', 'results', 'items']) {
        const nested = (payload as Record<string, unknown>)[key];

        if (Array.isArray(nested)) {
          absorb(nested);
        }
      }
    }
  }

  return [...pages.values()];
}

const CORPUS_CACHE_TTL_MS = 10 * 60_000;
const CORPUS_FAILURE_CACHE_TTL_MS = 30_000;

let corpusCache: {
  snapshot: BrainCorpusSnapshot | null;
  expiresAtMs: number;
  load: Promise<BrainCorpusSnapshot | null> | null;
  refresh: Promise<BrainCorpusSnapshot | null> | null;
  topUp: Promise<void> | null;
  topUpAtMs: number;
} = {
  snapshot: null,
  expiresAtMs: 0,
  load: null,
  refresh: null,
  topUp: null,
  topUpAtMs: 0,
};

export function resetBrainCorpusCache(): void {
  corpusCache = {
    snapshot: null,
    expiresAtMs: 0,
    load: null,
    refresh: null,
    topUp: null,
    topUpAtMs: 0,
  };
}

const CORPUS_TOP_UP_MIN_INTERVAL_MS = 3_000;

async function topUpCachedCorpus(): Promise<void> {
  const snapshot = corpusCache.snapshot;

  if (
    !snapshot ||
    snapshot.pages.length === 0 ||
    corpusCache.refresh ||
    Date.now() - corpusCache.topUpAtMs < CORPUS_TOP_UP_MIN_INTERVAL_MS
  ) {
    return;
  }

  if (corpusCache.topUp) {
    return corpusCache.topUp;
  }

  corpusCache.topUp = (async () => {
    const boundary = snapshot.pages.reduce<Date | null>(
      (latest, page) =>
        page.updatedAt && (!latest || page.updatedAt > latest)
          ? page.updatedAt
          : latest,
      null,
    );

    if (!boundary) {
      return;
    }

    const connection = await resolveBrainConnection('agent');

    if (!connection) {
      return;
    }

    const payloads = await callBrainTool(
      connection,
      'list_pages',
      {
        limit: CORPUS_LISTING_WINDOW,
        sort: 'updated_asc',
        updated_after: new Date(boundary.getTime() - 1).toISOString(),
      },
      { timeoutMs: CORPUS_REQUEST_TIMEOUT_MS },
    );
    const fresh = extractBrainCorpusPages(payloads);

    if (fresh.length === 0) {
      return;
    }

    if (fresh.length >= CORPUS_LISTING_WINDOW) {
      corpusCache.expiresAtMs = 0;
    }

    const merged = new Map(
      (corpusCache.snapshot ?? snapshot).pages.map((page) => [page.slug, page]),
    );

    for (const page of fresh) {
      merged.set(page.slug, page);
    }

    corpusCache.snapshot = {
      pages: [...merged.values()].sort(
        (left, right) =>
          (right.updatedAt?.getTime() ?? 0) -
            (left.updatedAt?.getTime() ?? 0) ||
          left.slug.localeCompare(right.slug),
      ),
    };
  })()
    .catch((error) => {
      console.warn(
        `[brain] corpus top-up failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    })
    .finally(() => {
      corpusCache.topUpAtMs = Date.now();
      corpusCache.topUp = null;
    });

  return corpusCache.topUp;
}

const CORPUS_LISTING_WINDOW = 100;

type CorpusCursor = {
  after: string | null;
  offset: number;
  lastSlug: string | null;
};

type BrainConnection = NonNullable<
  Awaited<ReturnType<typeof resolveBrainConnection>>
>;

type StoredBrainCorpus = {
  generatedAt: string;
  pages: Array<
    Omit<BrainCorpusPage, 'updatedAt'> & { updatedAt: string | null }
  >;
};

function corpusRedisKey(connection: BrainConnection): string {
  return `brain:settings:corpus:v1:${encodeURIComponent(connection.baseUrl)}`;
}

async function readStoredCorpus(
  connection: BrainConnection,
): Promise<{ snapshot: BrainCorpusSnapshot; generatedAtMs: number } | null> {
  try {
    const raw = await getRedis().get(corpusRedisKey(connection));

    if (!raw) {
      return null;
    }

    const stored = JSON.parse(raw) as StoredBrainCorpus;
    const generatedAtMs = new Date(stored.generatedAt).getTime();

    if (!Array.isArray(stored.pages) || Number.isNaN(generatedAtMs)) {
      return null;
    }

    return {
      generatedAtMs,
      snapshot: {
        pages: stored.pages.map((page) => ({
          ...page,
          updatedAt: toDate(page.updatedAt),
        })),
      },
    };
  } catch (error) {
    console.warn(
      `[brain] stored corpus read failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

async function storeCorpus(
  connection: BrainConnection,
  snapshot: BrainCorpusSnapshot,
): Promise<void> {
  const stored: StoredBrainCorpus = {
    generatedAt: new Date().toISOString(),
    pages: snapshot.pages.map((page) => ({
      ...page,
      updatedAt: page.updatedAt?.toISOString() ?? null,
    })),
  };

  try {
    await getRedis().set(corpusRedisKey(connection), JSON.stringify(stored));
  } catch (error) {
    console.warn(
      `[brain] stored corpus write failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function fetchBrainCorpus(
  connection: BrainConnection,
): Promise<BrainCorpusSnapshot | null> {
  try {
    const pages = new Map<string, BrainCorpusPage>();
    let cursor: CorpusCursor = { after: null, offset: 0, lastSlug: null };

    for (;;) {
      const overlapping = cursor.offset > 0 && cursor.lastSlug !== null;
      const requestOffset = overlapping ? cursor.offset - 1 : cursor.offset;
      const payloads = await callBrainTool(
        connection,
        'list_pages',
        {
          limit: CORPUS_LISTING_WINDOW,
          sort: 'updated_asc',
          ...(cursor.after ? { updated_after: cursor.after } : {}),
          ...(requestOffset > 0 ? { offset: requestOffset } : {}),
        },
        { timeoutMs: CORPUS_REQUEST_TIMEOUT_MS },
      );
      let window = extractBrainCorpusPages(payloads);
      const windowFull = window.length >= CORPUS_LISTING_WINDOW;

      if (overlapping) {
        if (window[0]?.slug !== cursor.lastSlug) {
          throw new Error(
            'list_pages ignored or invalidated the offset cursor',
          );
        }

        window = window.slice(1);
      }

      for (const page of window) {
        if (!pages.has(page.slug)) {
          pages.set(page.slug, page);
        }
      }

      if (!windowFull) {
        break;
      }

      const lastAt = window.at(-1)?.updatedAt ?? null;
      const earlier = lastAt
        ? window.filter((page) => page.updatedAt && page.updatedAt < lastAt)
        : [];
      const someEarlier = Boolean(
        lastAt &&
        window.some(
          (page) =>
            !page.updatedAt || page.updatedAt.getTime() !== lastAt.getTime(),
        ),
      );

      if (!lastAt || (someEarlier && earlier.length === 0)) {
        throw new Error('list_pages is not walkable in updated_at order');
      }

      let next: CorpusCursor;

      if (someEarlier) {
        const boundary = earlier.reduce((latest, page) =>
          page.updatedAt! > latest.updatedAt! ? page : latest,
        );
        next = {
          after: boundary.updatedAt!.toISOString(),
          offset: 0,
          lastSlug: null,
        };
      } else {
        next = {
          after: cursor.after,
          offset: cursor.offset + window.length,
          lastSlug: window.at(-1)!.slug,
        };
      }

      if (next.after === cursor.after && next.offset === cursor.offset) {
        throw new Error('list_pages ignored the pagination cursor');
      }

      cursor = next;
    }

    return {
      pages: [...pages.values()].sort(
        (left, right) =>
          (right.updatedAt?.getTime() ?? 0) -
            (left.updatedAt?.getTime() ?? 0) ||
          left.slug.localeCompare(right.slug),
      ),
    };
  } catch (error) {
    console.warn(
      `[brain] corpus listing failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return null;
  }
}

export async function readBrainCorpus(): Promise<BrainCorpusSnapshot | null> {
  if (corpusCache.expiresAtMs > Date.now()) {
    await topUpCachedCorpus();
    return corpusCache.snapshot;
  }

  const refresh = (connection?: BrainConnection) => {
    if (corpusCache.refresh) {
      return corpusCache.refresh;
    }

    corpusCache.refresh = (async () => {
      const resolved = connection ?? (await resolveBrainConnection('agent'));

      if (!resolved) {
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
        return null;
      }

      const snapshot = await fetchBrainCorpus(resolved);

      if (snapshot && snapshot.pages.length > 0) {
        corpusCache.snapshot = snapshot;
        corpusCache.expiresAtMs = Date.now() + CORPUS_CACHE_TTL_MS;
        corpusCache.topUpAtMs = Date.now();
        await storeCorpus(resolved, snapshot);
      } else if (snapshot) {
        corpusCache.snapshot = snapshot;
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
      } else {
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
      }

      return snapshot;
    })()
      .catch((error) => {
        console.warn(
          `[brain] corpus refresh failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
        return null;
      })
      .finally(() => {
        corpusCache.refresh = null;
      });

    return corpusCache.refresh;
  };

  if (corpusCache.snapshot) {
    if (corpusCache.snapshot.pages.length === 0) {
      return (await refresh()) ?? corpusCache.snapshot;
    }

    await topUpCachedCorpus();
    void refresh();
    return corpusCache.snapshot;
  }

  if (!corpusCache.load) {
    corpusCache.load = (async () => {
      const connection = await resolveBrainConnection('agent');

      if (!connection) {
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
        return null;
      }

      const stored = await readStoredCorpus(connection);

      if (!stored || stored.snapshot.pages.length === 0) {
        return refresh(connection);
      }

      corpusCache.snapshot = stored.snapshot;
      corpusCache.expiresAtMs = Math.max(
        stored.generatedAtMs + CORPUS_CACHE_TTL_MS,
        Date.now() + CORPUS_FAILURE_CACHE_TTL_MS,
      );

      await topUpCachedCorpus();

      if (stored.generatedAtMs + CORPUS_CACHE_TTL_MS <= Date.now()) {
        void refresh(connection);
      }

      return corpusCache.snapshot;
    })()
      .catch((error) => {
        console.warn(
          `[brain] corpus cache load failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        corpusCache.expiresAtMs = Date.now() + CORPUS_FAILURE_CACHE_TTL_MS;
        return null;
      })
      .finally(() => {
        corpusCache.load = null;
      });
  }

  return corpusCache.load;
}

export type BrainCorpusPageContent = BrainCorpusPage & {
  content: string | null;
};

export function extractBrainPageContent(
  slug: string,
  payloads: unknown[],
): BrainCorpusPageContent | null {
  let title: string | null = null;
  let updatedAt: Date | null = null;
  let content: string | null = null;

  for (const payload of payloads) {
    if (typeof payload === 'string') {
      content ??= payload;
      continue;
    }

    if (typeof payload !== 'object' || payload === null) {
      continue;
    }

    const record = payload as Record<string, unknown>;
    const nested =
      typeof record.page === 'object' && record.page !== null
        ? (record.page as Record<string, unknown>)
        : record;

    for (const key of ['compiled_truth', 'content', 'markdown', 'text']) {
      const value = nested[key];

      if (typeof value === 'string' && value.trim()) {
        content ??= value;
        break;
      }
    }

    if (typeof nested.title === 'string' && nested.title.trim()) {
      title ??= nested.title.trim();
    }

    const page = toCorpusPage(nested);

    if (page?.updatedAt) {
      updatedAt ??= page.updatedAt;
    }
  }

  if (content === null && title === null) {
    return null;
  }

  return { slug, title, updatedAt, content };
}

export async function readBrainPage(
  slug: string,
): Promise<BrainCorpusPageContent | null> {
  const connection = await resolveBrainConnection('agent');

  if (!connection) {
    return null;
  }

  try {
    return await readBrainPageWithConnection(connection, slug);
  } catch (error) {
    console.warn(
      `[brain] page read failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return null;
  }
}

async function readBrainPageWithConnection(
  connection: BrainConnection,
  slug: string,
): Promise<BrainCorpusPageContent | null> {
  const payloads = await callBrainTool(
    connection,
    'get_page',
    { slug, fuzzy: false },
    { timeoutMs: CORPUS_REQUEST_TIMEOUT_MS },
  );

  return extractBrainPageContent(slug, payloads);
}

export async function listRecentBrainTaskMemoryRefs(input: {
  userId: string;
  limit?: number;
}): Promise<RecentBrainTaskMemoryRef[]> {
  const boundedLimit = Math.max(1, Math.min(Math.floor(input.limit ?? 5), 10));
  return listRecentUserTaskMemoryRuns(db, {
    userId: input.userId,
    limit: boundedLimit,
  });
}

export async function readBrainTaskMemories(
  refs: RecentBrainTaskMemoryRef[],
): Promise<RecentBrainTaskMemory[]> {
  if (refs.length === 0) {
    return [];
  }

  const connection = await resolveBrainConnection('agent');
  if (!connection) {
    return [];
  }

  try {
    const memories = await Promise.all(
      refs.map(({ taskId, runId }) =>
        readBrainPageWithConnection(
          connection,
          `${brainNamespacePrefix('tasks')}${taskId}/runs/${runId}`,
        ),
      ),
    );

    return memories.flatMap((memory) =>
      memory?.content?.trim()
        ? [{ ...memory, content: memory.content.trim() }]
        : [],
    );
  } catch (error) {
    console.warn(
      `[brain] recent task-memory read failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return [];
  }
}

export async function readRecentBrainTaskMemories(input: {
  userId: string;
  limit?: number;
}): Promise<RecentBrainTaskMemory[]> {
  const refs = await listRecentBrainTaskMemoryRefs(input);
  return readBrainTaskMemories(refs);
}
