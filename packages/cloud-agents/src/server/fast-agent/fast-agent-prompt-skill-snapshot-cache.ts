type CacheEntry<TSnapshot> = {
  loadedAt: number;
  snapshot: TSnapshot;
};

type FastAgentPromptSkillSnapshotCacheOptions<TSnapshot> = {
  cleanup: (snapshot: TSnapshot) => Promise<void>;
  coldWaitMs?: number;
  freshMs?: number;
  maxEntries?: number;
  now?: () => number;
  retain?: (snapshot: TSnapshot) => TSnapshot;
  retryMs?: number;
  staleMs?: number;
};

const DEFAULT_FRESH_MS = 30 * 60_000;
const DEFAULT_STALE_MS = 24 * 60 * 60_000;
const DEFAULT_COLD_WAIT_MS = 1_500;
const DEFAULT_RETRY_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 128;

function evictOldest(map: Map<string, unknown>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

export class FastAgentPromptSkillSnapshotCache<TSnapshot> {
  private readonly cleanup: (snapshot: TSnapshot) => Promise<void>;
  private readonly coldWaitMs: number;
  private readonly entries = new Map<string, CacheEntry<TSnapshot>>();
  private readonly freshMs: number;
  private readonly inflight = new Map<string, Promise<TSnapshot>>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly retain: (snapshot: TSnapshot) => TSnapshot;
  private readonly retryAt = new Map<string, number>();
  private readonly retryMs: number;
  private readonly staleMs: number;

  constructor(options: FastAgentPromptSkillSnapshotCacheOptions<TSnapshot>) {
    this.cleanup = options.cleanup;
    this.coldWaitMs = options.coldWaitMs ?? DEFAULT_COLD_WAIT_MS;
    this.freshMs = options.freshMs ?? DEFAULT_FRESH_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
    this.retain = options.retain ?? ((snapshot) => snapshot);
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  }

  async get(key: string, load: () => Promise<TSnapshot>): Promise<TSnapshot> {
    const entry = this.entries.get(key);
    const age = entry ? this.now() - entry.loadedAt : undefined;

    const retryAt = this.retryAt.get(key);
    const backingOff = retryAt !== undefined && retryAt > this.now();
    if (retryAt !== undefined && !backingOff) this.retryAt.delete(key);

    if (entry && age !== undefined && age < this.staleMs) {
      if (age >= this.freshMs && !backingOff) {
        void this.load(key, load).catch(() => undefined);
      }
      return entry.snapshot;
    }

    if (backingOff) {
      throw new Error('Skill snapshot is unavailable.');
    }

    const loading = this.load(key, load);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        loading,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Skill snapshot is still loading.')),
            this.coldWaitMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      loading.catch(() => undefined);
    }
  }

  private load(
    key: string,
    load: () => Promise<TSnapshot>,
  ): Promise<TSnapshot> {
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const loading = (async () => {
      try {
        const loaded = await load();
        await this.cleanup(loaded).catch(() => undefined);
        const snapshot = this.retain(loaded);
        this.retryAt.delete(key);
        this.entries.delete(key);
        this.entries.set(key, { loadedAt: this.now(), snapshot });
        evictOldest(this.entries, this.maxEntries);
        return snapshot;
      } catch (error) {
        this.retryAt.delete(key);
        this.retryAt.set(key, this.now() + this.retryMs);
        evictOldest(this.retryAt, this.maxEntries);
        throw error;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, loading);
    return loading;
  }
}
