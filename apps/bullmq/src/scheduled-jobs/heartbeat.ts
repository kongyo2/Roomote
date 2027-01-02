import { REDIS_KEYS } from '@roomote/redis';

import { getRedis } from '../redis';

const BULLMQ_HEARTBEAT_TTL_SECONDS = 10 * 60;

export const heartbeatJob = async () => {
  const redis = getRedis();
  const now = Date.now();

  await redis.set(
    REDIS_KEYS.BULLMQ_HEARTBEAT,
    now.toString(),
    'EX',
    BULLMQ_HEARTBEAT_TTL_SECONDS,
  );

  const timestamp = new Date(now).toISOString();
  const key = 'scheduler:last-update';
  await redis.set(key, timestamp, 'EX', 24 * 60 * 60);

  const historyKey = 'scheduler:update-history';
  await redis.lpush(historyKey, timestamp);
  await redis.ltrim(historyKey, 0, 9);
};
