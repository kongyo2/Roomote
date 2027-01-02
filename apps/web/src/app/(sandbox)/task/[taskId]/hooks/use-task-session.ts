import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';

import {
  ACP_ENVELOPE_EVENT_TYPES,
  type CodingHarness,
  isExitedRunStatus,
  DEFAULT_CODING_HARNESS,
  type EnvironmentRecipe,
} from '@roomote/types';

import type { TaskWithAssociations } from '@/types';

import type { TaskRunDetail } from '@/lib/server';
import type { TaskRunVisiblePrompt } from '@/lib';

import type { AppRouter } from '@/trpc/routers/_app';
import { useTRPC } from '@/trpc/client';

import type { AcpUiMessage } from '../types';
import {
  classifySandboxTransportErrorCategory,
  type SandboxConnectionFailureCategory,
} from './services/sandbox-live-connection-diagnostics';

type RouterOutput = inferRouterOutputs<AppRouter>;

export type TaskArtifact = RouterOutput['artifacts']['forTask'][number];

type QuerySessionState =
  RouterOutput['sandboxSession']['byTaskId']['sessionState'];

export type SessionState = QuerySessionState | 'not-found' | 'error';

const EMPTY_ARTIFACTS: TaskArtifact[] = [];

export interface SandboxConnectionTarget {
  url: string;
  token: string;
}

export type SessionTaskRun = TaskRunDetail & {
  prRepo: string | null;
  prNumber: number | null;
  pullRequests?: Array<{
    repository: string;
    prNumber: number;
    prUrl?: string;
  }>;
  previewProxyBaseUrl?: string;
  canRetryFailedStart?: boolean;
};

export type SessionTask = TaskWithAssociations;

export interface TaskSession {
  taskId: string;

  task: SessionTask | null | undefined;

  harness: CodingHarness;

  taskRun: SessionTaskRun | null | undefined;

  token: string | undefined;

  artifacts: TaskArtifact[];

  onboardingEnvironment?: {
    name: string;
    isVerified: boolean;
    verificationTaskId: string | null;
    verificationTaskActive: boolean;
    verifiedAt: Date | null;
    verificationError: string | null;
    config: { environment_recipe?: EnvironmentRecipe } | undefined;
  } | null;

  prompt: AcpUiMessage | null;

  blank: boolean;

  sessionState: SessionState;

  draftPrompt: string | null;

  isSessionLoading: boolean;

  isTokenLoading: boolean;

  hasTransportError: boolean;
  transportErrorCategory: SandboxConnectionFailureCategory | null;

  isLoading: boolean;

  isSessionFetching: boolean;

  retryInitialLoad: () => Promise<void>;

  refreshConnection: () => Promise<SandboxConnectionTarget | null>;
}

interface UseTaskSessionOptions {
  refetchInterval?: number;
}

export function useTaskSession(
  taskId: string,
  { refetchInterval }: UseTaskSessionOptions = {},
): TaskSession {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [isSnapshotting, setIsSnapshotting] = useState(false);
  const effectiveRefetchInterval = (query?: {
    state?: { data?: { refetchInterval?: number } };
  }) =>
    query?.state?.data?.refetchInterval ??
    (isSnapshotting ? 2_000 : (refetchInterval ?? false));
  const sessionQuery = useQuery(
    trpc.sandboxSession.byTaskId.queryOptions(
      { taskId },
      {
        refetchInterval: effectiveRefetchInterval,
      },
    ),
  );
  const sessionRefetchInterval =
    sessionQuery.data?.refetchInterval ??
    (isSnapshotting ? 2_000 : (refetchInterval ?? false));

  useEffect(
    () =>
      setIsSnapshotting(
        !!(
          sessionQuery.data?.taskRun?.sleepRequestedAt ||
          sessionQuery.data?.taskRun?.snapshotRequestedAt
        ) &&
          !isExitedRunStatus(sessionQuery.data?.taskRun?.status) &&
          !sessionQuery.data?.taskRun?.snapshotCreatedAt &&
          !sessionQuery.data?.taskRun?.snapshotFailedAt,
      ),
    [sessionQuery.data],
  );

  const sessionState =
    sessionQuery.data?.sessionState ??
    (sessionQuery.isError ? 'error' : 'not-found');
  const runId = sessionQuery.data?.taskRun?.id;
  const tokenEnabled = sessionState === 'interactive' && !!runId;

  const tokenQuery = useQuery(
    trpc.auth.sandboxToken.queryOptions(
      { runId: runId! },
      {
        enabled: tokenEnabled,
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        refetchOnMount: false,
      },
    ),
  );

  const artifactsQuery = useQuery(
    trpc.artifacts.forTask.queryOptions(
      { taskId: sessionQuery.data?.taskId ?? taskId },
      {
        enabled:
          sessionQuery.isSuccess &&
          sessionQuery.data?.sessionState !== 'not-found',
        refetchInterval: sessionRefetchInterval,
      },
    ),
  );

  const task: SessionTask | null | undefined = sessionQuery.data?.task;
  const taskRun = sessionQuery.data?.taskRun as
    | SessionTaskRun
    | null
    | undefined;
  const artifacts = artifactsQuery.data ?? EMPTY_ARTIFACTS;

  const payloadBlank =
    taskRun && 'blank' in taskRun.payload ? taskRun.payload.blank : undefined;

  const promptTimestamp = useMemo(() => {
    const createdAt = task?.createdAt;

    if (createdAt instanceof Date) {
      return createdAt.getTime();
    }

    if (typeof createdAt === 'string' || typeof createdAt === 'number') {
      const parsed = new Date(createdAt).getTime();

      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }

    return Date.now();
  }, [task?.createdAt]);

  const taskUser = task?.user;

  const sessionPrompt: TaskRunVisiblePrompt | null | undefined =
    sessionQuery.data?.prompt;

  const prompt: AcpUiMessage | null = useMemo(
    () =>
      sessionPrompt
        ? {
            id: `prompt-${promptTimestamp}`,
            ts: promptTimestamp,
            role: 'user',
            kind: 'text',
            partial: false,
            visibleInTranscript: sessionPrompt.visibleInTranscript,
            sessionId: null,
            updateType: ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
            text: sessionPrompt.text,
            images: sessionPrompt.images,
            data: {},
            userName: taskUser?.name ?? null,
            userEmail: taskUser?.email ?? null,
            userImageUrl: taskUser?.imageUrl ?? null,
          }
        : null,
    [promptTimestamp, sessionPrompt, taskUser],
  );

  const isSessionLoading = sessionQuery.isLoading;
  const isSessionFetching = sessionQuery.isFetching;
  const isTokenLoading = tokenEnabled && tokenQuery.isLoading;

  const hasTransportError = tokenEnabled && tokenQuery.isError;
  const transportErrorCategory = hasTransportError
    ? classifySandboxTransportErrorCategory(tokenQuery.error)
    : null;

  const sessionRefetchRef = useRef(sessionQuery.refetch);
  sessionRefetchRef.current = sessionQuery.refetch;

  const sandboxTokenQueryOptionsRef = useRef(
    trpc.auth.sandboxToken.queryOptions,
  );
  sandboxTokenQueryOptionsRef.current = trpc.auth.sandboxToken.queryOptions;

  const retryInitialLoad = useCallback(async () => {
    await sessionRefetchRef.current();
  }, []);

  const refreshConnection = useCallback(async () => {
    const nextSession = await sessionRefetchRef.current();
    const nextRunId = nextSession.data?.taskRun?.id;
    const nextSandboxServerUrl = nextSession.data?.taskRun?.sandboxServerUrl;

    if (
      nextSession.data?.sessionState !== 'interactive' ||
      !nextRunId ||
      !nextSandboxServerUrl
    ) {
      return null;
    }

    const nextToken = await queryClient.fetchQuery(
      sandboxTokenQueryOptionsRef.current(
        { runId: nextRunId },
        {
          staleTime: 0,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
          refetchOnMount: false,
        },
      ),
    );

    if (!nextToken) {
      return null;
    }

    return {
      url: nextSandboxServerUrl,
      token: nextToken,
    };
  }, [queryClient]);

  return useMemo(
    () => ({
      taskId,
      task,
      harness: taskRun?.harness ?? DEFAULT_CODING_HARNESS,
      taskRun,
      token: tokenEnabled ? tokenQuery.data : undefined,
      artifacts,
      onboardingEnvironment: sessionQuery.data?.onboardingEnvironment ?? null,
      prompt,
      blank: !!payloadBlank,
      draftPrompt: task?.draftPrompt ?? null,
      sessionState,
      isSessionLoading,
      isSessionFetching,
      retryInitialLoad,
      isTokenLoading,
      hasTransportError,
      transportErrorCategory,
      isLoading: isSessionLoading || isTokenLoading,
      refreshConnection,
    }),
    [
      taskId,
      task,
      taskRun,
      tokenEnabled,
      tokenQuery.data,
      artifacts,
      sessionQuery.data?.onboardingEnvironment,
      prompt,
      payloadBlank,
      sessionState,
      isSessionLoading,
      isSessionFetching,
      retryInitialLoad,
      isTokenLoading,
      hasTransportError,
      transportErrorCategory,
      refreshConnection,
    ],
  );
}
