import crypto from 'node:crypto';

import { getRedis, type Redis } from './index';

const RELEASE_SCRIPT = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`;
const RENEW_SCRIPT = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('expire',KEYS[1],ARGV[2]) else return 0 end`;

async function safeRelease(
  redis: Redis,
  key: string,
  ownerId: string,
): Promise<void> {
  await redis.eval(RELEASE_SCRIPT, 1, key, ownerId).catch(() => {});
}

async function safeRenew(
  redis: Redis,
  key: string,
  ownerId: string,
  ttlSeconds: number,
): Promise<boolean> {
  const renewed = await redis
    .eval(RENEW_SCRIPT, 1, key, ownerId, ttlSeconds.toString())
    .catch(() => 0);

  return renewed === 1;
}

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

export type RedisLockRenewResult = 'renewed' | 'lost' | 'error';

export type RedisLockHandle = (() => Promise<void>) & {
  ownerId: string;
  renew: (ttlSeconds?: number) => Promise<boolean>;
  renewDetailed: (ttlSeconds?: number) => Promise<RedisLockRenewResult>;
};

export type ContentionResult<T> =
  | { acquired: true; value: T }
  | { acquired: false; value: T }
  | { acquired: false; value: undefined };

export interface ContentionOptions<T> {
  ttlSeconds?: number;
  poll?: {
    intervalMs?: number;
    maxAttempts?: number;
  };
  onAcquired: () => Promise<T>;
  onContended: () => Promise<T | undefined>;
  redis?: Redis;
}

export interface RedisLockOptions {
  ttlSeconds?: number;
  redis?: Redis;
}

export async function acquireRedisLock(
  key: string,
  options: RedisLockOptions = {},
): Promise<RedisLockHandle | null> {
  const ttl = options.ttlSeconds ?? 30;
  const redis = options.redis ?? getRedis();
  const ownerId = crypto.randomUUID();

  const acquired = await redis.set(key, ownerId, 'EX', ttl, 'NX');

  if (!acquired) {
    return null;
  }

  const release = (async () => {
    await safeRelease(redis, key, ownerId);
  }) as RedisLockHandle;

  release.ownerId = ownerId;
  release.renew = async (ttlSeconds = ttl) =>
    safeRenew(redis, key, ownerId, ttlSeconds);

  release.renewDetailed = async (ttlSeconds = ttl) => {
    try {
      const renewed = await redis.eval(
        RENEW_SCRIPT,
        1,
        key,
        ownerId,
        ttlSeconds.toString(),
      );
      return renewed === 1 ? 'renewed' : 'lost';
    } catch {
      return 'error';
    }
  };

  return release;
}

export async function withRedisLock<T>(
  key: string,
  options: RedisLockOptions,
  fn: () => Promise<T>,
): Promise<LockResult<T>> {
  const ttl = options.ttlSeconds ?? 30;
  const redis = options.redis ?? getRedis();
  const ownerId = crypto.randomUUID();

  const acquired = await redis.set(key, ownerId, 'EX', ttl, 'NX');

  if (!acquired) {
    return { acquired: false };
  }

  try {
    const value = await fn();
    return { acquired: true, value };
  } catch (error) {
    await safeRelease(redis, key, ownerId);
    throw error;
  }
}

export async function withContention<T>(
  key: string,
  options: ContentionOptions<T>,
): Promise<ContentionResult<T>> {
  const redis = options.redis ?? getRedis();
  const ttlSeconds = options.ttlSeconds ?? 30;
  const intervalMs = options.poll?.intervalMs ?? 500;
  const maxAttempts = options.poll?.maxAttempts ?? 10;

  const lockResult = await withRedisLock(key, { ttlSeconds, redis }, async () =>
    options.onAcquired(),
  );

  if (lockResult.acquired) {
    return { acquired: true, value: lockResult.value };
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));

    const value = await options.onContended();

    if (value !== undefined) {
      return { acquired: false, value };
    }
  }

  return { acquired: false, value: undefined };
}
