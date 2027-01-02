import { createTRPCProxyClient, httpBatchLink, httpLink } from '@trpc/client';
import { DEFAULT_AUTH_BYPASS_HEADER_NAME } from '@roomote/types';
import superjson from 'superjson';

import { retryAsync } from './retry';
import * as auth from '../auth';
import * as githubInstallations from '../github-installations';
import * as slackInstallations from '../slack-installations';
import * as linearInstallations from '../linear-installations';
import * as linearSessions from '../linear-sessions';
import * as repositories from '../repositories';
import * as taskRuns from '../task-runs';
import * as environments from '../environments';
import * as mcpConnections from '../mcp-connections';
import * as userApiKeys from '../user-api-keys';
import * as llmUsage from '../llm-usage';
import * as instanceSkills from '../instance-skills';
import * as toolApprovals from '../tool-approvals';
import type { AppRouter, AppRouterInput, AppRouterOutput } from '../types';

export type { AppRouter, AppRouterInput, AppRouterOutput };
export * from '../http-integrations';
export type { GithubInstallation } from '../github-installations';
export type { SlackInstallation } from '../slack-installations';
export type { LinearSessionConnection } from '../linear-sessions';
export type { LinearInstallation } from '../linear-installations';
export type { Repository } from '../repositories';
export type { ParsedPR } from '../pull-request-links';
export type {
  TaskRun,
  DequeuedTaskRun,
  DequeuedResumeTaskRun,
} from '../task-runs';
export type { Environment, EnvironmentListItem } from '../environments';
export type { InstanceSkillDefinition } from '../instance-skills';
export { instanceSkills };
export {
  detectPullRequestsFromToolResultEnvelope,
  parsePRFromOutput,
  parsePRsFromAuthoritativeToolResultOutput,
  parsePRsFromGhPrCheckoutToolResult,
  parsePRsFromGhPrCreateToolResult,
  parsePRsFromGhPrListToolResult,
  parsePRsFromText,
  parseRepoFromCommand,
} from '../pull-request-links';

export const sdk = {
  auth,
  githubInstallations,
  slackInstallations,
  linearInstallations,
  linearSessions,
  repositories,
  taskRuns,
  environments,
  mcpConnections,
  userApiKeys,
  llmUsage,
  instanceSkills,
  toolApprovals,
};

export interface CreateClientOptions {
  url?: string;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

const WORKER_QUERY_RETRYABLE_STATUS_CODES = new Set([408, 429, 502, 503, 504]);
const WORKER_QUERY_RETRY_MAX_ATTEMPTS = 4;
const WORKER_QUERY_RETRY_BASE_DELAY_MS = 250;

type FetchLike = typeof fetch;

export interface WorkerQueryRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
}

const WORKER_STARTUP_MUTATION_RETRY_OPTIONS: WorkerQueryRetryOptions = {
  maxAttempts: 4,
  baseDelayMs: 1_000,
};

const RETRYABLE_WORKER_TRPC_MUTATION_PATHS = new Map<
  string,
  WorkerQueryRetryOptions
>([
  ['taskRuns.recordMessageEnvelope', {}],
  ['taskRuns.renderSlackLiveTaskCard', {}],
  ['taskRuns.claimGoalContinuation', {}],
  ['taskRuns.releaseGoalContinuation', {}],
  ['taskRuns.dequeue', WORKER_STARTUP_MUTATION_RETRY_OPTIONS],
  ['taskRuns.resume', WORKER_STARTUP_MUTATION_RETRY_OPTIONS],
]);

function isQueryRequest(method?: string): boolean {
  return (method ?? 'GET').toUpperCase() === 'GET';
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function resolveApiUrl(baseUrl: string, path: string): string {
  const normalizedBaseUrl = stripTrailingSlashes(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;

  return `${normalizedBaseUrl}${normalizedPath}`;
}

function isPostRequest(method?: string): boolean {
  return (method ?? 'GET').toUpperCase() === 'POST';
}

function getRequestMethod(
  input: RequestInfo | URL,
  init?: RequestInit,
): string {
  if (init?.method) {
    return init.method;
  }

  return input instanceof Request ? input.method : 'GET';
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }

  if (input instanceof URL) {
    return input.toString();
  }

  return input.url;
}

function getWorkerTrpcProcedurePaths(requestUrl: string): string[] {
  try {
    const pathname = new URL(requestUrl, 'http://localhost').pathname;
    const trpcPathIndex = pathname.indexOf('/trpc/');

    if (trpcPathIndex === -1) {
      return [];
    }

    return pathname
      .slice(trpcPathIndex + '/trpc/'.length)
      .split(',')
      .map((path) => path.trim())
      .filter((path) => path.length > 0);
  } catch {
    return [];
  }
}

function isJsonContentType(contentType?: string | null): boolean {
  if (!contentType) {
    return false;
  }

  const mimeType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (!mimeType) {
    return false;
  }

  return mimeType === 'application/json' || mimeType.endsWith('+json');
}

async function assertValidWorkerTrpcResponse(
  response: Response,
  requestUrl: string,
): Promise<void> {
  const contentType = response.headers.get('content-type');
  if (isJsonContentType(contentType)) {
    return;
  }

  throw new Error(
    `Worker callback tRPC endpoint ${requestUrl} returned non-JSON content-type ${
      contentType ? JSON.stringify(contentType) : '"missing"'
    }.`,
  );
}

function shouldRetryWorkerQueryResponse(status: number): boolean {
  return WORKER_QUERY_RETRYABLE_STATUS_CODES.has(status);
}

type WorkerTrpcRetryPlan =
  | { retryable: false }
  | { retryable: true; maxAttempts: number; baseDelayMs: number };

function resolveWorkerTrpcRetryPlan(
  method: string,
  requestUrl: string,
): WorkerTrpcRetryPlan {
  if (isQueryRequest(method)) {
    return {
      retryable: true,
      maxAttempts: WORKER_QUERY_RETRY_MAX_ATTEMPTS,
      baseDelayMs: WORKER_QUERY_RETRY_BASE_DELAY_MS,
    };
  }

  if (!isPostRequest(method)) {
    return { retryable: false };
  }

  const procedurePaths = getWorkerTrpcProcedurePaths(requestUrl);

  if (procedurePaths.length === 0) {
    return { retryable: false };
  }

  let maxAttempts = Infinity;
  let baseDelayMs = Infinity;

  for (const path of procedurePaths) {
    const overrides = RETRYABLE_WORKER_TRPC_MUTATION_PATHS.get(path);

    if (!overrides) {
      return { retryable: false };
    }

    maxAttempts = Math.min(
      maxAttempts,
      overrides.maxAttempts ?? WORKER_QUERY_RETRY_MAX_ATTEMPTS,
    );
    baseDelayMs = Math.min(
      baseDelayMs,
      overrides.baseDelayMs ?? WORKER_QUERY_RETRY_BASE_DELAY_MS,
    );
  }

  return { retryable: true, maxAttempts, baseDelayMs };
}

function getWorkerQueryRetryDelayMs(
  attemptNumber: number,
  baseDelayMs: number,
): number {
  return baseDelayMs * 2 ** (attemptNumber - 1);
}

export function createWorkerFetchWithRetry(
  baseFetch: FetchLike = globalThis.fetch.bind(globalThis),
  options: WorkerQueryRetryOptions = {},
): FetchLike {
  return async (input, init) => {
    const requestMethod = getRequestMethod(input, init);
    const requestUrl = getRequestUrl(input);
    const retryPlan = resolveWorkerTrpcRetryPlan(requestMethod, requestUrl);

    const maxAttempts =
      options.maxAttempts ??
      (retryPlan.retryable
        ? retryPlan.maxAttempts
        : WORKER_QUERY_RETRY_MAX_ATTEMPTS);
    const baseDelayMs =
      options.baseDelayMs ??
      (retryPlan.retryable
        ? retryPlan.baseDelayMs
        : WORKER_QUERY_RETRY_BASE_DELAY_MS);

    if (!retryPlan.retryable || maxAttempts <= 1) {
      const response = await baseFetch(input, init);

      await assertValidWorkerTrpcResponse(response, requestUrl);
      return response;
    }

    const response = await retryAsync(() => baseFetch(input, init), {
      maxAttempts,
      signal: init?.signal,
      getDelayMs: (attemptNumber) =>
        getWorkerQueryRetryDelayMs(attemptNumber, baseDelayMs),
      shouldRetry: ({ error, result }) => {
        if (error) {
          return true;
        }

        if (!result) {
          return false;
        }

        const contentType = result.headers.get('content-type');

        return (
          shouldRetryWorkerQueryResponse(result.status) ||
          !isJsonContentType(contentType)
        );
      },
    });

    await assertValidWorkerTrpcResponse(response, requestUrl);
    return response;
  };
}

export function createClient(options: CreateClientOptions = {}) {
  const { url = process.env.TRPC_URL ?? 'http://localhost:3001', headers } =
    options;

  return createTRPCProxyClient<AppRouter>({
    links: [
      httpBatchLink({
        url: resolveApiUrl(url, '/trpc'),
        transformer: superjson,
        headers: headers ?? (() => ({})),
      }),
    ],
  });
}

function createWorkerLinkOptions() {
  return {
    url: resolveApiUrl(
      process.env.TRPC_URL ?? 'http://localhost:3001',
      '/trpc',
    ),
    transformer: superjson,
    headers: () => buildWorkerHeaders(),
    fetch: createWorkerFetchWithRetry(),
  };
}

export function buildWorkerHeaders(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const headers: Record<string, string> = {};

  if (env.AUTH_TOKEN) {
    headers.Authorization = `Bearer ${env.AUTH_TOKEN}`;
  }

  const bypassValue = env.ROOMOTE_AUTH_BYPASS_VALUE?.trim();
  if (bypassValue) {
    const headerName =
      env.ROOMOTE_AUTH_BYPASS_HEADER_NAME?.trim().toLowerCase() ||
      DEFAULT_AUTH_BYPASS_HEADER_NAME;
    headers[headerName] = bypassValue;
  }

  return headers;
}

export const workerClient = createTRPCProxyClient<AppRouter>({
  links: [httpBatchLink(createWorkerLinkOptions())],
});

export const workerHeartbeatClient = createTRPCProxyClient<AppRouter>({
  links: [
    httpLink(createWorkerLinkOptions()),
  ],
});
