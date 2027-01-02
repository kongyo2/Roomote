import { initTRPC } from '@trpc/server';
import superjson from 'superjson';
import type {
  AuthTokenContext,
  RunTokenContext,
  CodingHarness,
} from '@roomote/types';

import '@trpc/client';

import type { HarnessLogger } from '../logging';
import type { WorkerEnv } from '../env';
import type {
  ActorMismatchPolicy,
  PrepareActorScopedTurnResult,
} from '../run-task/prepare-actor-scoped-turn';
import type { Harness } from './lib/harness';
import type { HarnessManager } from './lib/harness-manager';

export const DEFAULT_COMMAND_TIMEOUT = 300_000;

export interface Context {
  workingDirectory: string;
  harnessLogger?: HarnessLogger;
  harness: Harness;
  harnessManager?: HarnessManager;
  auth: AuthTokenContext | RunTokenContext | null;

  runId?: number;

  taskRunTaskId?: string;

  slackReplySatisfactionStateFile?: string;

  codingHarness?: CodingHarness;

  workerEnv?: WorkerEnv;

  taskRuntime?: {
    homeDir: string;
    runtimeEnv: Record<string, string | undefined>;
  };

  prepareActorScopedTurn?: (
    targetUserId?: string,
    options?: {
      allowMcpReconnect?: boolean;
      deferReconnectUntilTurnBoundary?: boolean;
      onMismatch?: ActorMismatchPolicy;
    },
  ) => Promise<PrepareActorScopedTurnResult>;

  applyTaskModelSettingsUpdate?: () => Promise<{
    application: 'restarted' | 'deferred' | 'unavailable';
  }>;
}

const t = initTRPC.context<Context>().create({ transformer: superjson });

export const router = t.router;

export const publicProcedure = t.procedure;
