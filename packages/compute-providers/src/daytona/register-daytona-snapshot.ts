import { Daytona } from '@daytonaio/sdk';
import { WORKER_RUNTIME_SCHEMA_TAG } from '@roomote/types';

export const DAYTONA_WORKER_SNAPSHOT_NAME_PREFIX = 'roomote-worker';

export function deriveDaytonaWorkerSnapshotName(imageRef: string): string {
  const imageTag = imageRef.includes(':')
    ? imageRef.slice(imageRef.lastIndexOf(':') + 1)
    : 'latest';

  const sanitizedTag = imageTag.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

  return `${DAYTONA_WORKER_SNAPSHOT_NAME_PREFIX}-${sanitizedTag}-${WORKER_RUNTIME_SCHEMA_TAG}`;
}

export interface RegisterDaytonaWorkerSnapshotOptions {
  apiKey: string;
  apiUrl?: string;
  target?: string;
  imageRef: string;
  snapshotName?: string;
  onLog?: (chunk: string) => void;
}

export interface RegisteredDaytonaWorkerSnapshot {
  snapshotName: string;
}

function isAlreadyExistsError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();

  return message.includes('already exists') || message.includes('conflict');
}

export async function registerDaytonaWorkerSnapshot(
  options: RegisterDaytonaWorkerSnapshotOptions,
): Promise<RegisteredDaytonaWorkerSnapshot> {
  const { apiKey, apiUrl, target, imageRef, onLog } = options;

  if (!imageRef.includes('/')) {
    throw new Error(
      `Daytona snapshot registration needs a registry-qualified worker image; got "${imageRef}"`,
    );
  }

  const snapshotName =
    options.snapshotName ?? deriveDaytonaWorkerSnapshotName(imageRef);

  console.log(
    `[registerDaytonaWorkerSnapshot] Starting ${JSON.stringify({
      imageRef,
      snapshotName,
      apiUrl: apiUrl ?? '(default)',
      target: target ?? '(default)',
    })}`,
  );

  const sdk = new Daytona({
    apiKey,
    ...(apiUrl ? { apiUrl } : {}),
    ...(target ? { target } : {}),
  });

  try {
    await sdk.snapshot.create(
      { name: snapshotName, image: imageRef },
      {
        ...(onLog ? { onLogs: onLog } : {}),
      },
    );
  } catch (error) {
    if (!isAlreadyExistsError(error)) {
      throw error;
    }

    const existing = await sdk.snapshot.get(snapshotName);

    if (existing.state !== 'active') {
      throw new Error(
        `Daytona snapshot "${snapshotName}" already exists but is in state "${existing.state}"; delete it in Daytona and retry`,
      );
    }

    console.log(
      `[registerDaytonaWorkerSnapshot] Reusing existing active snapshot ${snapshotName}`,
    );
  }

  console.log(
    `[registerDaytonaWorkerSnapshot] Snapshot registered ${JSON.stringify({
      snapshotName,
    })}`,
  );

  return { snapshotName };
}
