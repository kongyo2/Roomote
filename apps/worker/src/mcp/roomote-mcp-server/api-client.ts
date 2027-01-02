import { DEFAULT_AUTH_BYPASS_HEADER_NAME } from '@roomote/types';
import type { TaskArtifactType } from '@roomote/types';

import type {
  ArtifactConfig,
  ArtifactMetadata,
  CreateArtifactResponse,
  DownloadUrlResponse,
  ListArtifactsResponse,
} from './types.js';

const DEFAULT_PLATFORM_API_TIMEOUT_MS = 120_000;
export const ARTIFACT_TRANSFER_TIMEOUT_MS = 600_000;

export function resolvePlatformApiTimeoutMs(): number {
  const raw = process.env.ROOMOTE_MCP_PLATFORM_API_TIMEOUT_MS?.trim();

  if (!raw) {
    return DEFAULT_PLATFORM_API_TIMEOUT_MS;
  }

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_PLATFORM_API_TIMEOUT_MS;
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  context: { label: string; timeoutMs?: number },
): Promise<Response> {
  const timeoutMs = context.timeoutMs ?? resolvePlatformApiTimeoutMs();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  try {
    return await fetch(url, { ...options, signal });
  } catch (error) {
    if (timeoutSignal.aborted) {
      throw new Error(
        `${context.label}: no response from the Roomote API within ${timeoutMs}ms; the request was aborted and is safe to retry.`,
      );
    }

    throw error;
  }
}

export function buildApiHeaders(
  config: Pick<
    ArtifactConfig,
    'token' | 'authBypassHeaderName' | 'authBypassHeaderValue'
  >,
  headers: Record<string, string> = {},
): Record<string, string> {
  const result: Record<string, string> = {
    Authorization: `Bearer ${config.token}`,
    ...headers,
  };

  if (config.authBypassHeaderValue) {
    result[config.authBypassHeaderName ?? DEFAULT_AUTH_BYPASS_HEADER_NAME] =
      config.authBypassHeaderValue;
  }

  return result;
}

export async function parseApiError(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const json = JSON.parse(text) as { error?: string };
    return json.error ?? text;
  } catch {
    return text;
  }
}

export async function createArtifactRecord(
  config: ArtifactConfig,
  params: {
    taskId: string;
    path: string;
    artifactType: TaskArtifactType;
    contentType: string;
    size: number;
  },
): Promise<CreateArtifactResponse> {
  const artifactType = params.artifactType;
  const createPath =
    artifactType === 'plan'
      ? '/api/artifacts/plan'
      : artifactType === 'visual-proof'
        ? '/api/artifacts/visual-proof'
        : '/api/artifacts';
  const response = await fetchWithTimeout(
    `${config.platformApiUrl}${createPath}`,
    {
      method: 'POST',
      headers: buildApiHeaders(config, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(params),
    },
    { label: 'Failed to create artifact' },
  );

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(`Failed to create artifact: ${response.status} ${error}`);
  }

  return (await response.json()) as CreateArtifactResponse;
}

export async function uploadToPresignedUrl(
  uploadUrl: string,
  content: Buffer,
  contentType: string,
): Promise<void> {
  const response = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'Content-Length': content.length.toString(),
      },
      body: new Uint8Array(content),
    },
    {
      label: 'Failed to upload to S3',
      timeoutMs: ARTIFACT_TRANSFER_TIMEOUT_MS,
    },
  );

  if (!response.ok) {
    throw new Error(
      `Failed to upload to S3: ${response.status} ${response.statusText}`,
    );
  }

  if (!response.headers.get('etag')) {
    throw new Error(
      'Failed to upload to S3: successful response did not include an ETag',
    );
  }
}

export async function confirmUpload(
  config: ArtifactConfig,
  artifactId: string,
  taskId: string,
): Promise<void> {
  const url = `${config.platformApiUrl}/api/artifacts/${encodeURIComponent(artifactId)}/upload_complete?taskId=${encodeURIComponent(taskId)}`;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let retryable = true;
    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: buildApiHeaders(config),
        },
        { label: 'Failed to confirm upload' },
      );

      if (response.ok) {
        return;
      }

      lastError = new Error(
        `Failed to confirm upload: ${response.status} ${response.statusText}`,
      );
      if (response.status < 500) {
        retryable = false;
        throw lastError;
      }
    } catch (error) {
      lastError =
        error instanceof Error ? error : new Error('Failed to confirm upload');
      if (!retryable) {
        throw lastError;
      }
    }
  }

  throw lastError ?? new Error('Failed to confirm upload');
}

export async function uploadArtifact(
  config: ArtifactConfig,
  params: {
    taskId: string;
    path: string;
    artifactType: TaskArtifactType;
    contentType: string;
    content: Buffer;
  },
): Promise<{
  artifactId: string;
  version: number;
  viewUrl: string;
  standaloneViewUrl?: string;
  artifactType: TaskArtifactType;
  rawUrl?: string;
}> {
  const record = await createArtifactRecord(config, {
    taskId: params.taskId,
    path: params.path,
    artifactType: params.artifactType,
    contentType: params.contentType,
    size: params.content.length,
  });

  await uploadToPresignedUrl(
    record.uploadUrl,
    params.content,
    params.contentType,
  );
  await confirmUpload(config, record.id, params.taskId);

  return {
    artifactId: record.id,
    version: record.version,
    viewUrl: record.viewUrl,
    ...(record.standaloneViewUrl && {
      standaloneViewUrl: record.standaloneViewUrl,
    }),
    artifactType: record.artifactType,
    ...(record.rawUrl && { rawUrl: record.rawUrl }),
  };
}

export async function fetchArtifactMetadata(
  config: ArtifactConfig,
  params: { taskId: string; path: string; version?: number },
): Promise<ArtifactMetadata> {
  const encodedPath = params.path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const versionQuery =
    params.version !== undefined ? `?v=${params.version}` : '';

  const response = await fetchWithTimeout(
    `${config.platformApiUrl}/api/tasks/${encodeURIComponent(params.taskId)}/artifacts/${encodedPath}${versionQuery}`,
    {
      method: 'GET',
      headers: buildApiHeaders(config),
    },
    { label: 'Failed to fetch artifact metadata' },
  );

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(
      `Failed to fetch artifact metadata: ${response.status} ${error}`,
    );
  }

  return (await response.json()) as ArtifactMetadata;
}

export async function listArtifacts(
  config: ArtifactConfig,
  params: { taskId: string; artifactType?: TaskArtifactType },
): Promise<ListArtifactsResponse> {
  const typeQuery = params.artifactType
    ? `?artifactType=${encodeURIComponent(params.artifactType)}`
    : '';

  const response = await fetchWithTimeout(
    `${config.platformApiUrl}/api/tasks/${encodeURIComponent(params.taskId)}/artifacts${typeQuery}`,
    {
      method: 'GET',
      headers: buildApiHeaders(config),
    },
    { label: 'Failed to list artifacts' },
  );

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(`Failed to list artifacts: ${response.status} ${error}`);
  }

  return (await response.json()) as ListArtifactsResponse;
}

export async function getDownloadUrl(
  config: ArtifactConfig,
  artifactId: string,
  taskId: string,
): Promise<DownloadUrlResponse> {
  const response = await fetchWithTimeout(
    `${config.platformApiUrl}/api/artifacts/${encodeURIComponent(artifactId)}/url?taskId=${encodeURIComponent(taskId)}`,
    {
      method: 'GET',
      headers: buildApiHeaders(config),
    },
    { label: 'Failed to get download URL' },
  );

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(`Failed to get download URL: ${response.status} ${error}`);
  }

  return (await response.json()) as DownloadUrlResponse;
}
