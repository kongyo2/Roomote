import {
  and,
  backfillBrainMemoryEvents,
  countBrainCollectorItemsByCollector,
  db,
  eq,
  getBrainMemoryEventSummary,
  isNull,
  resolveBrainEnabledState,
  resolveModelProviderEnvValue,
  listBrainSyncStates,
  mcpConnections,
  requeueFailedBrainMemoryEvents,
  setBrainEnabled,
} from '@roomote/db/server';
import {
  isBrainEmbeddingAvailable,
  readBrainCorpus,
  readBrainPage,
  readBrainStats,
  requestBrainBackfill,
  resolveBrainSourceRequirements,
  resolveBrainInferenceProvider,
  type BrainCorpusSnapshot,
} from '@roomote/sdk/server';
import {
  BRAIN_MCP_ID,
  BRAIN_SOURCES,
  BRAIN_OTHER_NAMESPACE_ID,
  brainNamespaceLabel,
  resolveBrainNamespaceId,
  isMcpConnectionGbrainConfig,
  parseBrainBackfillCompletedCount,
  resolveBrainSourceIdForCollector,
  resolveBrainSourceIdForCurrentCollector,
  type BrainNamespaceBucketId,
  type BrainSourceId,
  type BrainSourceRequirement,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import { Env } from '@/lib/server/env';

import { assertAdmin } from '../setup/shared';

const EMPTY_MEMORY_SUMMARY: Awaited<
  ReturnType<typeof getBrainMemoryEventSummary>
> = {
  byStatus: { pending: 0, processing: 0, done: 0, skipped: 0, failed: 0 },
  lastProcessedAt: null,
  lastError: null,
  historicalCompletedRunsWithoutEvent: 0,
  recentCompletedRunsWithoutEvent: 0,
};

export type BrainStatus =
  | 'connected'
  | 'unreachable'
  | 'incomplete'
  | 'not_configured';

export type BrainSourceStatus =
  | 'ingesting'
  | 'backfilling'
  | 'idle'
  | 'not_connected';

export type BrainSourceSummary = {
  id: BrainSourceId;
  label: string;
  description: string;
  namespaceLabel: string;
  status: BrainSourceStatus;
  lastSyncedAt: Date | null;
  streams: number;
  backfillProgress: { read: number; total: number } | null;
  trackedItems: number;
};

export type BrainNamespaceSummary = {
  id: BrainNamespaceBucketId;
  label: string;
  pages: number;
};

export type BrainCorpusSummary = {
  reachable: boolean;
  listedPages: number;
  totalPages: number | null;
  namespaces: BrainNamespaceSummary[];
  activityByDay: Array<{ date: string; pages: number }>;
};

export type BrainSettings = {
  status: BrainStatus;
  statusDetail: string | null;
  enabled: boolean;
  enabledFromLegacyKey: boolean;
  url: string | null;
  inferenceProvider: 'openrouter' | 'openai' | 'helper' | null;
  keySource: 'brain' | 'deployment' | null;
  recall: {
    mode: 'semantic' | 'keyword-only' | 'unknown';
    embeddedCount: number | null;
    chunkCount: number | null;
  };
  embeddingsAvailable: boolean;
  corpus: BrainCorpusSummary;
  sources: BrainSourceSummary[];
  taskMemories: {
    byStatus: Record<
      'pending' | 'processing' | 'done' | 'skipped' | 'failed',
      number
    >;
    total: number;
    lastProcessedAt: Date | null;
    lastError: string | null;
    historicalCompletedRunsWithoutEvent: number;
    recentCompletedRunsWithoutEvent: number;
  };
};

const ACTIVITY_WINDOW_DAYS = 30;

function buildActivityByDay(
  pages: Array<{ updatedAt: Date | null }>,
): Array<{ date: string; pages: number }> {
  const counts = new Map<string, number>();
  const today = new Date();

  for (let offset = ACTIVITY_WINDOW_DAYS - 1; offset >= 0; offset--) {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() - offset);
    counts.set(day.toISOString().slice(0, 10), 0);
  }

  for (const page of pages) {
    if (!page.updatedAt) {
      continue;
    }

    const key = page.updatedAt.toISOString().slice(0, 10);

    if (counts.has(key)) {
      counts.set(key, counts.get(key)! + 1);
    }
  }

  return [...counts.entries()].map(([date, count]) => ({
    date,
    pages: count,
  }));
}

function summarizeCorpus(
  snapshot: Awaited<ReturnType<typeof readBrainCorpus>>,
): BrainCorpusSummary {
  if (!snapshot) {
    return {
      reachable: false,
      listedPages: 0,
      totalPages: null,
      namespaces: [],
      activityByDay: [],
    };
  }

  const counts = new Map<BrainNamespaceBucketId, number>();

  for (const page of snapshot.pages) {
    const namespaceId = resolveBrainNamespaceId(page.slug);
    counts.set(namespaceId, (counts.get(namespaceId) ?? 0) + 1);
  }

  const namespaces = [...counts.entries()]
    .map(([id, pages]) => ({ id, label: brainNamespaceLabel(id), pages }))
    .sort((left, right) => {
      if (left.id === BRAIN_OTHER_NAMESPACE_ID) return 1;
      if (right.id === BRAIN_OTHER_NAMESPACE_ID) return -1;
      return right.pages - left.pages || left.label.localeCompare(right.label);
    });

  return {
    reachable: true,
    listedPages: snapshot.pages.length,
    totalPages: null,
    namespaces,
    activityByDay: buildActivityByDay(snapshot.pages),
  };
}

export function summarizeSources(input: {
  syncStates: Awaited<ReturnType<typeof listBrainSyncStates>>;
  itemCounts: Awaited<ReturnType<typeof countBrainCollectorItemsByCollector>>;
  requirements: Record<BrainSourceRequirement, boolean>;
  taskMemoriesActive: boolean;
  taskMemoriesLastProcessedAt: Date | null;
}): BrainSourceSummary[] {
  const statesBySource = new Map<
    BrainSourceId,
    Array<(typeof input.syncStates)[number]>
  >();

  for (const state of input.syncStates) {
    const sourceId = resolveBrainSourceIdForCurrentCollector(state.collectorId);

    if (!sourceId) {
      continue;
    }

    statesBySource.set(sourceId, [
      ...(statesBySource.get(sourceId) ?? []),
      state,
    ]);
  }

  const itemsBySource = new Map<BrainSourceId, number>();

  for (const row of input.itemCounts) {
    const sourceId = resolveBrainSourceIdForCollector(row.collectorId);

    if (!sourceId) {
      continue;
    }

    itemsBySource.set(sourceId, (itemsBySource.get(sourceId) ?? 0) + row.items);
  }

  return BRAIN_SOURCES.map((source) => {
    const states = statesBySource.get(source.id) ?? [];
    const connected = source.requires
      ? input.requirements[source.requires]
      : true;
    const lastSyncedAt = states.reduce<Date | null>(
      (latest, state) =>
        state.watermark && (!latest || state.watermark > latest)
          ? state.watermark
          : latest,
      source.id === 'task-memories' ? input.taskMemoriesLastProcessedAt : null,
    );
    const parents = states.filter((state) =>
      source.collectorIds.includes(state.collectorId),
    );
    const children = states.filter(
      (state) => !source.collectorIds.includes(state.collectorId),
    );
    const backfilling = parents.some(
      (state) =>
        state.backfillCursor && !state.backfillCompletedAt && !state.watermark,
    );
    const streams = children.length > 0 ? children.length : states.length;
    const backfillProgress = ((): { read: number; total: number } | null => {
      if (!backfilling) {
        return null;
      }

      for (const parent of parents) {
        if (!parent.backfillCursor || parent.backfillCompletedAt) {
          continue;
        }

        const read = parseBrainBackfillCompletedCount(parent.backfillCursor);

        if (read !== null && children.length > 0) {
          return {
            read: Math.min(read, children.length),
            total: children.length,
          };
        }
      }

      const read = states.filter((state) => state.backfillCompletedAt).length;

      return streams > 0
        ? { read: Math.min(read, streams), total: streams }
        : null;
    })();
    const active =
      source.id === 'task-memories'
        ? input.taskMemoriesActive || states.length > 0
        : states.length > 0;

    return {
      id: source.id,
      label: source.label,
      description: source.description,
      namespaceLabel: brainNamespaceLabel(source.namespaceId),
      status: !connected
        ? ('not_connected' as const)
        : backfilling
          ? ('backfilling' as const)
          : active
            ? ('ingesting' as const)
            : ('idle' as const),
      lastSyncedAt,
      streams,
      backfillProgress,
      trackedItems: itemsBySource.get(source.id) ?? 0,
    };
  });
}

async function hasBrainCredentials(): Promise<boolean> {
  if (Env.R_GBRAIN_AGENT_TOKEN) {
    return true;
  }

  const stored = await db.query.mcpConnections.findFirst({
    where: and(
      eq(mcpConnections.mcpId, BRAIN_MCP_ID),
      isNull(mcpConnections.userId),
    ),
  });

  return isMcpConnectionGbrainConfig(stored?.authConfig);
}

export async function getBrainSettingsCommand(
  auth: UserAuthSuccess,
): Promise<BrainSettings> {
  assertAdmin(auth);

  const enabledState = await resolveBrainEnabledState();
  const configured = enabledState.enabled;
  const url = Env.R_GBRAIN_URL ?? null;

  const [
    inference,
    corpusSnapshot,
    stats,
    syncStates,
    itemCounts,
    memories,
    requirements,
    embeddingsAvailable,
  ] = await Promise.all([
    resolveBrainInferenceProvider(),
    configured ? readBrainCorpus() : null,
    configured ? readBrainStats() : null,
    configured ? listBrainSyncStates(db) : [],
    configured ? countBrainCollectorItemsByCollector(db) : [],
    configured ? getBrainMemoryEventSummary(db) : EMPTY_MEMORY_SUMMARY,
    resolveBrainSourceRequirements(),
    isBrainEmbeddingAvailable(),
  ]);

  const corpus = summarizeCorpus(corpusSnapshot);

  corpus.totalPages = stats?.pageCount ?? null;

  const recall: BrainSettings['recall'] =
    stats && (stats.chunkCount ?? 0) > 0
      ? {
          mode: (stats.embeddedCount ?? 0) > 0 ? 'semantic' : 'keyword-only',
          embeddedCount: stats.embeddedCount,
          chunkCount: stats.chunkCount,
        }
      : { mode: 'unknown', embeddedCount: null, chunkCount: null };

  const provisioned =
    configured && !corpus.reachable ? await hasBrainCredentials() : true;

  const keySource: BrainSettings['keySource'] = !inference
    ? null
    : (
          await resolveModelProviderEnvValue([
            inference.providerId === 'openrouter'
              ? 'R_BRAIN_OPENROUTER_API_KEY'
              : 'R_BRAIN_OPENAI_API_KEY',
          ])
        )?.trim()
      ? 'brain'
      : 'deployment';
  const memoryTotal = Object.values(memories.byStatus).reduce(
    (total, value) => total + value,
    0,
  );

  const { status, statusDetail } = ((): {
    status: BrainStatus;
    statusDetail: string | null;
  } => {
    if (!configured) {
      return {
        status: 'not_configured',
        statusDetail:
          'Memory is turned off for this deployment. Enable it to give agents shared memory.',
      };
    }

    if (!url) {
      return {
        status: 'incomplete',
        statusDetail:
          'A Memory provider key is set, but no Memory service URL is configured, so there is nowhere to store memories.',
      };
    }

    if (!inference && !Env.R_BRAIN_EMBEDDINGS_UPSTREAM_URL) {
      return {
        status: 'incomplete',
        statusDetail:
          'Memory has no embeddings provider, so it can only match keywords. Configure a provider key or an embeddings upstream to enable semantic recall.',
      };
    }

    if (corpus.reachable) {
      return { status: 'connected', statusDetail: null };
    }

    if (!provisioned) {
      return {
        status: 'incomplete',
        statusDetail:
          'Roomote has not been able to provision its Memory credentials yet. This resolves on its own once Memory has started.',
      };
    }

    return {
      status: 'unreachable',
      statusDetail:
        'Memory did not answer. Ingestion holds its position while it is down, so nothing is lost.',
    };
  })();

  return {
    status,
    statusDetail,
    enabled: enabledState.enabled,
    enabledFromLegacyKey: enabledState.enabled && enabledState.fromLegacyKey,
    url,
    inferenceProvider: inference?.providerId ?? 'helper',
    embeddingsAvailable,
    keySource,
    recall,
    corpus,
    sources: summarizeSources({
      syncStates,
      itemCounts,
      requirements,
      taskMemoriesActive: memoryTotal > 0,
      taskMemoriesLastProcessedAt: memories.lastProcessedAt,
    }),
    taskMemories: {
      byStatus: memories.byStatus,
      total: memoryTotal,
      lastProcessedAt: memories.lastProcessedAt,
      lastError: memories.lastError,
      historicalCompletedRunsWithoutEvent:
        memories.historicalCompletedRunsWithoutEvent,
      recentCompletedRunsWithoutEvent: memories.recentCompletedRunsWithoutEvent,
    },
  };
}

export async function setMemoryEnabledCommand(
  auth: UserAuthSuccess,
  input: { enabled: boolean },
): Promise<{ enabled: boolean }> {
  assertAdmin(auth);

  await setBrainEnabled(input.enabled);

  if (input.enabled) {
    void requestBrainBackfill('memory-enabled');
  }

  return { enabled: input.enabled };
}

export async function backfillBrainTaskMemoriesCommand(
  auth: UserAuthSuccess,
): Promise<{ queued: number }> {
  assertAdmin(auth);

  return { queued: await backfillBrainMemoryEvents(db) };
}

export async function retryFailedBrainTaskMemoriesCommand(
  auth: UserAuthSuccess,
): Promise<{ requeued: number }> {
  assertAdmin(auth);

  return { requeued: await requeueFailedBrainMemoryEvents(db) };
}

export type BrainPageListing = {
  reachable: boolean;
  total: number;
  nextOffset: number | null;
  pages: Array<{
    slug: string;
    title: string;
    namespaceId: BrainNamespaceBucketId;
    namespaceLabel: string;
    updatedAt: Date | null;
  }>;
};

function toListedPage(page: {
  slug: string;
  title: string | null;
  updatedAt: Date | null;
}): BrainPageListing['pages'][number] {
  const namespaceId = resolveBrainNamespaceId(page.slug);

  return {
    slug: page.slug,
    title: page.title ?? page.slug,
    namespaceId,
    namespaceLabel: brainNamespaceLabel(namespaceId),
    updatedAt: page.updatedAt,
  };
}

export function paginateBrainCorpus(
  snapshot: BrainCorpusSnapshot,
  input: {
    search?: string;
    namespaceId?: string;
    offset: number;
    limit: number;
  },
): Omit<BrainPageListing, 'reachable'> {
  const needle = input.search?.trim().toLowerCase() ?? '';
  const filtered = snapshot.pages.filter((page) => {
    const namespaceId = resolveBrainNamespaceId(page.slug);

    return (
      (!input.namespaceId || namespaceId === input.namespaceId) &&
      (!needle ||
        page.slug.toLowerCase().includes(needle) ||
        page.title?.toLowerCase().includes(needle))
    );
  });
  const pages = filtered
    .slice(input.offset, input.offset + input.limit)
    .map(toListedPage);

  return {
    total: filtered.length,
    nextOffset:
      input.offset + pages.length < filtered.length
        ? input.offset + pages.length
        : null,
    pages,
  };
}

export async function listBrainPagesCommand(
  auth: UserAuthSuccess,
  input: {
    search?: string;
    namespaceId?: string;
    offset: number;
    limit: number;
  },
): Promise<BrainPageListing> {
  assertAdmin(auth);

  const snapshot = await readBrainCorpus();

  if (!snapshot) {
    return { reachable: false, total: 0, nextOffset: null, pages: [] };
  }

  return { reachable: true, ...paginateBrainCorpus(snapshot, input) };
}

const PAGE_CONTENT_PREVIEW_LIMIT = 32_000;

type BrainPageContent = {
  slug: string;
  title: string;
  updatedAt: Date | null;
  content: string | null;
  contentTruncated: boolean;
};

export async function getBrainPageCommand(
  auth: UserAuthSuccess,
  input: { slug: string },
): Promise<BrainPageContent | null> {
  assertAdmin(auth);

  const page = await readBrainPage(input.slug);

  if (!page) {
    return null;
  }

  const contentTruncated =
    (page.content?.length ?? 0) > PAGE_CONTENT_PREVIEW_LIMIT;

  return {
    slug: page.slug,
    title: page.title ?? page.slug,
    updatedAt: page.updatedAt,
    content: contentTruncated
      ? page.content!.slice(0, PAGE_CONTENT_PREVIEW_LIMIT)
      : page.content,
    contentTruncated,
  };
}
