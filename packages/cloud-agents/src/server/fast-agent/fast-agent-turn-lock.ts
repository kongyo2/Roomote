import { acquireRedisLock, getRedis } from '@roomote/redis';
import type {
  FastAgentConversation,
  FastAgentTurnActivity,
} from './fast-agent-conversation';
import { releaseFastAgentDurableTurnClaim } from './fast-agent-conversation-repository';

const FAST_AGENT_TURN_LOCK_PREFIX = 'fast-agent:conversation-lock:';
const FAST_AGENT_TURN_LOCK_TTL_SECONDS = 600;
const FAST_AGENT_TURN_LOCK_RENEW_MS =
  (FAST_AGENT_TURN_LOCK_TTL_SECONDS * 1_000) / 3;
const FAST_AGENT_TURN_LOCK_RETRY_MS = 500;
const FAST_AGENT_TURN_STOP_PREFIX = 'fast-agent:conversation-stop:';
const FAST_AGENT_TURN_STOP_TTL_SECONDS = 60;
const FAST_AGENT_TURN_STOP_POLL_MS = 250;
const FAST_AGENT_TURN_STOP_WAIT_MS = 15_000;
const FAST_AGENT_TURN_STOP_WAIT_POLL_MS = 100;
const FAST_AGENT_ACTIVITY_CLEANUP_TIMEOUT_MS = 5_000;
const REQUEST_TURN_STOP_SCRIPT = `local owner=redis.call('get',KEYS[1]); if not owner then return false end; redis.call('set',KEYS[2],owner,'EX',ARGV[1]); return owner`;
const CLEAR_TURN_STOP_SCRIPT = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`;
type TurnActivityCleanup = Pick<FastAgentTurnActivity, 'settle' | 'dispose'>;
type FastAgentConversationLockIdentity =
  | FastAgentConversation
  | {
      surface: FastAgentConversation['surface'];
      workspaceId: string;
      conversationId: string;
    };
const turnActivityRegistrations = new WeakMap<
  AbortSignal,
  (activity: TurnActivityCleanup) => () => void
>();
const activeFastAgentTurnLocks = new Set<FastAgentTurnLockHandle>();
const shutdownCloseoutResolvers = new WeakMap<AbortSignal, () => void>();
const shutdownCloseoutPendingSignals = new WeakSet<AbortSignal>();
let processShutdownReason: FastAgentProcessShutdownError | null = null;

export function registerFastAgentTurnActivity(
  signal: AbortSignal,
  activity: TurnActivityCleanup,
): (() => void) | undefined {
  return turnActivityRegistrations.get(signal)?.(activity);
}

export class FastAgentTurnLockLostError extends Error {
  constructor() {
    super('Fast conversation lock ownership was lost.');
    this.name = 'FastAgentTurnLockLostError';
  }
}

export class FastAgentProcessShutdownError extends Error {
  constructor(public readonly signal: NodeJS.Signals) {
    super(`Fast turn interrupted by process shutdown (${signal}).`);
    this.name = 'FastAgentProcessShutdownError';
  }
}

export class FastAgentSessionStoppedError extends Error {
  constructor() {
    super('Fast session turn stopped by the user.');
    this.name = 'FastAgentSessionStoppedError';
  }
}

export type FastAgentTurnLockHandle = (() => Promise<void>) & {
  signal: AbortSignal;
  abort: (reason?: unknown) => Promise<void>;
  abortForShutdown: (reason: FastAgentProcessShutdownError) => Promise<void>;
  shutdownCloseoutSettled: Promise<void>;
  durableRowId?: string;
  durableResume?: () => Promise<void>;
  afterRelease?: () => Promise<void>;
};

export function markFastAgentShutdownCloseoutSettled(
  signal: AbortSignal,
): void {
  shutdownCloseoutResolvers.get(signal)?.();
}

export function markFastAgentShutdownCloseoutPending(
  signal: AbortSignal,
): void {
  if (!signal.aborted && shutdownCloseoutResolvers.has(signal)) {
    shutdownCloseoutPendingSignals.add(signal);
  }
}

export async function abortActiveFastAgentTurns(
  reason: FastAgentProcessShutdownError,
): Promise<number> {
  processShutdownReason ??= reason;
  const activeLocks = [...activeFastAgentTurnLocks];
  await Promise.allSettled(
    activeLocks.map((lock) => lock.abortForShutdown(processShutdownReason!)),
  );
  await Promise.allSettled(
    activeLocks
      .filter((lock) => lock.durableRowId)
      .map(async (lock) => {
        const released = await releaseFastAgentDurableTurnClaim(
          lock.durableRowId!,
        ).catch((error) => {
          console.warn(
            `[Fast Agent] Failed to release durable turn claim during shutdown: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        });
        if (released) {
          await lock.durableResume?.().catch((error) => {
            console.warn(
              `[Fast Agent] Failed to wake durable turn resume during shutdown: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        }
      }),
  );
  return activeLocks.length;
}

const turnSettleWaiters = new Set<() => void>();

function notifyTurnSettleWaitersIfIdle() {
  if (activeFastAgentTurnLocks.size > 0) return;
  for (const waiter of [...turnSettleWaiters]) waiter();
}

export function beginFastAgentTurnDrain(
  reason: FastAgentProcessShutdownError,
): void {
  processShutdownReason ??= reason;
}

export async function waitForActiveFastAgentTurnsToSettle(
  timeoutMs: number,
): Promise<number> {
  if (timeoutMs > 0 && activeFastAgentTurnLocks.size > 0) {
    await new Promise<void>((resolve) => {
      const settle = () => {
        clearTimeout(deadline);
        turnSettleWaiters.delete(settle);
        resolve();
      };
      turnSettleWaiters.add(settle);
      const deadline = setTimeout(settle, timeoutMs);
      deadline.unref();
    });
  }
  return activeFastAgentTurnLocks.size;
}

export function buildFastAgentTurnLockKey(
  conversation: FastAgentConversationLockIdentity,
): string {
  return `${FAST_AGENT_TURN_LOCK_PREFIX}${conversation.surface}:${conversation.workspaceId}:${conversation.conversationId}`;
}

function buildFastAgentTurnStopKey(
  conversation: FastAgentConversationLockIdentity,
): string {
  return `${FAST_AGENT_TURN_STOP_PREFIX}${conversation.surface}:${conversation.workspaceId}:${conversation.conversationId}`;
}

export type FastAgentTurnStopOutcome = 'stopped' | 'not_running' | 'timed_out';

export async function requestFastAgentTurnStop(
  conversation: FastAgentConversationLockIdentity,
): Promise<FastAgentTurnStopOutcome> {
  const redis = getRedis();
  const lockKey = buildFastAgentTurnLockKey(conversation);
  const stopKey = buildFastAgentTurnStopKey(conversation);
  const owner = await redis.eval(
    REQUEST_TURN_STOP_SCRIPT,
    2,
    lockKey,
    stopKey,
    FAST_AGENT_TURN_STOP_TTL_SECONDS.toString(),
  );
  if (typeof owner !== 'string' || owner.length === 0) return 'not_running';

  const deadline = Date.now() + FAST_AGENT_TURN_STOP_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await redis.get(lockKey)) !== owner) return 'stopped';
    await new Promise((resolve) =>
      setTimeout(resolve, FAST_AGENT_TURN_STOP_WAIT_POLL_MS),
    );
  }
  return 'timed_out';
}

export async function acquireFastAgentTurnLock(params: {
  conversation: FastAgentConversation;
  maxWaitMs?: number;
}) {
  if (processShutdownReason) return null;

  const key = buildFastAgentTurnLockKey(params.conversation);
  const maxAttempts =
    params.maxWaitMs === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(
          1,
          Math.ceil(params.maxWaitMs / FAST_AGENT_TURN_LOCK_RETRY_MS) + 1,
        );

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (processShutdownReason) return null;
    const release = await acquireRedisLock(key, {
      ttlSeconds: FAST_AGENT_TURN_LOCK_TTL_SECONDS,
    });
    if (release) {
      const stopKey = buildFastAgentTurnStopKey(params.conversation);
      const ownership = new AbortController();
      let redisReleased = false;
      let turnSettlement: Promise<void> | undefined;
      let ownershipLost = false;
      let activity: TurnActivityCleanup | undefined;
      let redisReleasePromise: Promise<void> | undefined;
      let stopRequestPending = false;
      const stopRequestTimer = setInterval(() => {
        if (stopRequestPending || ownership.signal.aborted) return;
        stopRequestPending = true;
        void getRedis()
          .get(stopKey)
          .then((requestedOwner) => {
            if (requestedOwner === release.ownerId) {
              ownership.abort(new FastAgentSessionStoppedError());
              clearInterval(stopRequestTimer);
            }
          })
          .catch((error) => {
            console.warn(
              `[Fast Agent] Failed to check the Session stop signal: ${error instanceof Error ? error.message : String(error)}`,
            );
          })
          .finally(() => {
            stopRequestPending = false;
          });
      }, FAST_AGENT_TURN_STOP_POLL_MS);
      stopRequestTimer.unref();
      const disposeActivity = (target = activity) => {
        try {
          void target?.dispose().catch((error) => {
            console.warn(
              '[Fast Agent] Failed to dispose surface activity:',
              error,
            );
          });
        } catch (error) {
          console.warn(
            '[Fast Agent] Failed to dispose surface activity:',
            error,
          );
        }
      };
      turnActivityRegistrations.set(ownership.signal, (next) => {
        if (ownership.signal.aborted || redisReleasePromise) {
          disposeActivity(next);
          return () => {};
        }
        activity = next;
        return () => {
          if (activity === next) activity = undefined;
        };
      });
      let renewalPending = false;
      const renewalTimer = setInterval(() => {
        if (renewalPending) return;
        renewalPending = true;
        void release
          .renewDetailed()
          .then((result) => {
            if (!redisReleased && result === 'lost') {
              ownershipLost = true;
              disposeActivity();
              ownership.abort(new FastAgentTurnLockLostError());
              clearInterval(renewalTimer);
              console.error(
                `[Fast Agent] Conversation lock ownership was lost for ${key}.`,
              );
            }
          })
          .finally(() => {
            renewalPending = false;
          });
      }, FAST_AGENT_TURN_LOCK_RENEW_MS);
      renewalTimer.unref();

      const releaseRedisTurnLock = () => {
        redisReleasePromise ??= (async () => {
          const cleanup = activity;
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            if (cleanup) {
              await Promise.race([
                ownershipLost ? cleanup.dispose() : cleanup.settle(),
                new Promise<void>((resolve) => {
                  deadline = setTimeout(() => {
                    console.warn(
                      '[Fast Agent] Surface activity cleanup timed out before lock release.',
                    );
                    resolve();
                  }, FAST_AGENT_ACTIVITY_CLEANUP_TIMEOUT_MS);
                  deadline.unref();
                }),
              ]);
            }
          } catch (error) {
            console.warn(
              '[Fast Agent] Failed to settle surface activity before lock release:',
              error,
            );
          } finally {
            clearTimeout(deadline);
            disposeActivity(cleanup);
            redisReleased = true;
            clearInterval(renewalTimer);
            clearInterval(stopRequestTimer);
            await getRedis()
              .eval(CLEAR_TURN_STOP_SCRIPT, 1, stopKey, release.ownerId)
              .catch(() => undefined);
            await release();
            void releaseTurnLock.afterRelease?.().catch((error) => {
              console.warn(
                `[Fast Agent] Post-release work failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
          }
        })();
        return redisReleasePromise;
      };
      let shutdownCloseoutSettled = false;
      let resolveShutdownCloseout: (() => void) | undefined;
      const shutdownCloseoutPromise = new Promise<void>((resolve) => {
        resolveShutdownCloseout = resolve;
      });
      const settleShutdownCloseout = () => {
        if (shutdownCloseoutSettled) return;
        shutdownCloseoutSettled = true;
        shutdownCloseoutPendingSignals.delete(ownership.signal);
        shutdownCloseoutResolvers.delete(ownership.signal);
        resolveShutdownCloseout?.();
      };
      shutdownCloseoutResolvers.set(ownership.signal, settleShutdownCloseout);
      const releaseTurnLock = (() => {
        turnSettlement ??= (async () => {
          try {
            if (
              ownership.signal.reason instanceof FastAgentProcessShutdownError
            ) {
              settleShutdownCloseout();
              await shutdownCloseoutPromise;
            }
            await releaseRedisTurnLock();
          } finally {
            settleShutdownCloseout();
            activeFastAgentTurnLocks.delete(releaseTurnLock);
            notifyTurnSettleWaitersIfIdle();
          }
        })();
        return turnSettlement;
      }) as FastAgentTurnLockHandle;
      releaseTurnLock.signal = ownership.signal;
      releaseTurnLock.abort = async (reason) => {
        ownership.abort(reason);
        await releaseRedisTurnLock();
      };
      releaseTurnLock.abortForShutdown = async (reason) => {
        ownership.abort(reason);
        if (
          ownership.signal.reason instanceof FastAgentProcessShutdownError &&
          shutdownCloseoutPendingSignals.has(ownership.signal)
        ) {
          await shutdownCloseoutPromise;
        }
        await releaseRedisTurnLock();
      };
      releaseTurnLock.shutdownCloseoutSettled = shutdownCloseoutPromise;
      activeFastAgentTurnLocks.add(releaseTurnLock);
      if (processShutdownReason) {
        ownership.abort(processShutdownReason);
        await releaseTurnLock();
        return null;
      }
      return releaseTurnLock;
    }

    if (attempt + 1 < maxAttempts) {
      await new Promise((resolve) =>
        setTimeout(resolve, FAST_AGENT_TURN_LOCK_RETRY_MS),
      );
    }
  }

  return null;
}
