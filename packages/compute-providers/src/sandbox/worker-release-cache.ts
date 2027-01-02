import type { SandboxLogFn } from '@roomote/types';

import {
  getWorkerReleaseSelectionCacheKey,
  normalizeWorkerReleaseSelection,
  type WorkerReleaseSelection,
} from './worker-release-selection';
import {
  downloadWorkerReleaseArchive,
  fetchWorkerReleaseMetadata,
} from './worker-release-github';

interface CachedRelease {
  tag: string;
  version: string;
  archive: Buffer;
}

const cache = new Map<string, CachedRelease>();

const inflight = new Map<string, Promise<CachedRelease>>();

async function fetchAndCache(
  selection?: Partial<WorkerReleaseSelection>,
  onLog?: SandboxLogFn,
): Promise<CachedRelease> {
  const metadata = await fetchWorkerReleaseMetadata(selection);
  const resolvedKey = getWorkerReleaseSelectionCacheKey({
    channel: metadata.channel,
    version: metadata.version,
  });

  const cached = cache.get(resolvedKey);

  if (cached) {
    logInfo(`Using cached worker release ${metadata.tag}`, onLog);
    return cached;
  }

  logInfo(`Downloading worker release ${metadata.tag} from GitHub...`, onLog);

  const archive = await downloadWorkerReleaseArchive(metadata.assetUrl);

  logInfo(
    `Downloaded worker release ${metadata.tag} (${(archive.length / 1024 / 1024).toFixed(1)}MB)`,
    onLog,
  );

  const entry: CachedRelease = {
    tag: metadata.tag,
    version: metadata.version,
    archive,
  };
  cache.set(resolvedKey, entry);

  return entry;
}

export async function getWorkerRelease(
  selection?: Partial<WorkerReleaseSelection>,
  onLog?: SandboxLogFn,
): Promise<CachedRelease> {
  const resolvedSelection = normalizeWorkerReleaseSelection(selection);
  const key = getWorkerReleaseSelectionCacheKey(resolvedSelection);
  const cached = resolvedSelection.version ? cache.get(key) : undefined;

  if (cached) {
    logInfo(`Using cached worker release ${cached.tag}`, onLog);
    return cached;
  }

  const pending = inflight.get(key);

  if (pending) {
    logInfo(`Joining in-flight request for worker release ${key}`, onLog);
    return pending;
  }

  const promise = fetchAndCache(resolvedSelection, onLog);
  inflight.set(key, promise);

  try {
    return await promise;
  } finally {
    inflight.delete(key);
  }
}

export function clearWorkerReleaseCache(): void {
  cache.clear();
  inflight.clear();
}

function logInfo(message: string, onLog?: SandboxLogFn): void {
  if (onLog) {
    onLog('info', message);
    return;
  }

  console.log(message);
}
