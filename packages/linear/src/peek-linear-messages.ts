import { getRedis } from '@roomote/redis';

export async function peekLinearMessageCount(runId: number): Promise<number> {
  const redis = getRedis();
  const key = `linear:messages:${runId}`;
  return redis.llen(key);
}
