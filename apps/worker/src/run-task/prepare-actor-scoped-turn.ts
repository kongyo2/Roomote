import { sdk } from '@roomote/sdk/client';

import { syncRuntimeGitAuthor } from '../lib/sync-runtime-git-author';
import type { RefreshActorScopedMcpResult } from './actor-scoped-mcp-refresh';
import type { ActorMismatchSkipNotifier } from './actor-mismatch-notice';

export type ActorMismatchPolicy = 'block' | 'skip';

export type PrepareActorScopedTurnResult =
  | false
  | { skippedMismatch: true }
  | { skippedMismatch?: false; effectiveUserId: string | null };

interface PrepareActorScopedTurnOptions {
  runId?: number;
  targetUserId?: string;
  workingDirectory: string;
  logPrefix: string;
  allowMcpReconnect?: boolean;
  deferReconnectUntilTurnBoundary?: boolean;
  onMismatch?: ActorMismatchPolicy;
  getLastKnownActorUserId?: () => string | null;
  hasPendingGitAuthorSync?: () => boolean;
  onActorSynced?: (userId: string | null) => void;
  onGitAuthorSyncFailed?: () => void;
  notifyMismatchSkipped?: ActorMismatchSkipNotifier;
  logger: {
    info?: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  refreshActorScopedIntegrations?: (
    targetUserId?: string,
    options?: {
      deferReconnectUntilTurnBoundary?: boolean;
    },
  ) => Promise<RefreshActorScopedMcpResult>;
}

interface SyncActorScopedTurnStateOptions {
  runId?: number;
  targetUserId?: string;
  workingDirectory: string;
  logPrefix: string;
  onMismatch?: ActorMismatchPolicy;
  getLastKnownActorUserId?: () => string | null;
  hasPendingGitAuthorSync?: () => boolean;
  onActorSynced?: (userId: string | null) => void;
  onGitAuthorSyncFailed?: () => void;
  notifyMismatchSkipped?: ActorMismatchSkipNotifier;
  logger: {
    warn?: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

type SyncActorScopedTurnStateResult =
  | { ok: false }
  | { ok: true; skippedMismatch: true }
  | { ok: true; skippedMismatch?: false; effectiveUserId: string | null };

export async function syncActorScopedTurnState({
  runId,
  targetUserId,
  workingDirectory,
  logPrefix,
  onMismatch = 'block',
  getLastKnownActorUserId,
  hasPendingGitAuthorSync,
  onActorSynced,
  onGitAuthorSyncFailed,
  notifyMismatchSkipped,
  logger,
}: SyncActorScopedTurnStateOptions): Promise<SyncActorScopedTurnStateResult> {
  if (!runId || !targetUserId) {
    return { ok: false };
  }

  const lastKnownUserId = getLastKnownActorUserId?.();
  let outcome: Awaited<ReturnType<typeof sdk.taskRuns.syncActingUserId>>;

  try {
    outcome = await sdk.taskRuns.syncActingUserId({
      runId,
      newUserId: targetUserId,
      lastKnownUserId,
    });
  } catch (error) {
    logger.error(
      `${logPrefix} Failed to reconcile actingUserId for task run ${runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { ok: false };
  }

  if (outcome.result === 'not-found') {
    logger.error(
      `${logPrefix} Task run ${runId} was not found while reconciling actingUserId; skipping actor-scoped MCP refresh`,
    );
    return { ok: false };
  }

  if (outcome.result === 'mismatch') {
    const serverActorUserId = outcome.actingUserId ?? null;

    if (onMismatch === 'block') {
      logger.error(
        `${logPrefix} Blocking turn for task run ${runId}: sender ${targetUserId} is not the server-side acting user (${serverActorUserId ?? 'none'}) and no trusted writer switched the run to them`,
      );
      return { ok: false };
    }

    (logger.warn ?? logger.error)(
      `${logPrefix} Skipping message content for task run ${runId}: sender ${targetUserId} is not the server-side acting user (${serverActorUserId ?? 'none'}); asking the sender to resend`,
    );
    await notifyMismatchSkipped?.({
      senderUserId: targetUserId,
      serverActorUserId,
    });

    return { ok: true, skippedMismatch: true };
  }

  const effectiveUserId = outcome.actingUserId ?? null;

  if (outcome.result === 'updated' || hasPendingGitAuthorSync?.()) {
    try {
      await syncRuntimeGitAuthor({
        runId,
        workingDirectory,
      });
      onActorSynced?.(effectiveUserId);
    } catch (error) {
      onGitAuthorSyncFailed?.();
      logger.error(
        `${logPrefix} Failed to update git author for task run ${runId} (will retry on the next turn): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return { ok: true, effectiveUserId };
}

export async function prepareActorScopedTurn({
  runId,
  targetUserId,
  workingDirectory,
  logPrefix,
  allowMcpReconnect = true,
  deferReconnectUntilTurnBoundary = false,
  onMismatch = 'block',
  getLastKnownActorUserId,
  hasPendingGitAuthorSync,
  onActorSynced,
  onGitAuthorSyncFailed,
  notifyMismatchSkipped,
  logger,
  refreshActorScopedIntegrations,
}: PrepareActorScopedTurnOptions): Promise<PrepareActorScopedTurnResult> {
  if (!runId || !targetUserId) {
    return { effectiveUserId: targetUserId ?? null };
  }

  logger.info?.(
    `${logPrefix} Preparing actor-scoped turn for task run ${runId}: targetUserId=${targetUserId} allowMcpReconnect=${allowMcpReconnect}`,
  );

  const syncResult = await syncActorScopedTurnState({
    runId,
    targetUserId,
    workingDirectory,
    logPrefix,
    onMismatch,
    getLastKnownActorUserId,
    hasPendingGitAuthorSync,
    onActorSynced,
    onGitAuthorSyncFailed,
    notifyMismatchSkipped,
    logger,
  });

  if (!syncResult.ok) {
    logger.info?.(
      `${logPrefix} Skipping actor-scoped MCP refresh because actor reconciliation blocked the turn for task run ${runId}`,
    );
    return false;
  }

  if (syncResult.skippedMismatch) {
    return { skippedMismatch: true };
  }

  const { effectiveUserId } = syncResult;

  if (!allowMcpReconnect) {
    logger.info?.(
      `${logPrefix} Deferring actor-scoped MCP refresh until the queued turn boundary for task run ${runId}`,
    );
    return { effectiveUserId };
  }

  try {
    const refreshResult = await refreshActorScopedIntegrations?.(
      effectiveUserId ?? undefined,
      {
        deferReconnectUntilTurnBoundary,
      },
    );

    if (refreshResult?.didFail) {
      if (!refreshResult.actorChanged) {
        logger.info?.(
          `${logPrefix} Actor-scoped MCP refresh failed for task run ${runId}, but the mounted actor is unchanged; continuing with existing MCP state`,
        );
        return { effectiveUserId };
      }

      logger.info?.(
        `${logPrefix} Blocking actor-scoped turn delivery because MCP refresh failed for task run ${runId}`,
      );
      return false;
    }
  } catch (error) {
    logger.error(
      `${logPrefix} Failed to refresh actor-scoped MCP config for task run ${runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }

  return { effectiveUserId };
}
