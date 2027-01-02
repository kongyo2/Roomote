import { getInstallationOctokit } from '@roomote/github';
import { getRedis } from '@roomote/redis';

export type OctokitClient = Awaited<ReturnType<typeof getInstallationOctokit>>;

export type RedisClient = ReturnType<typeof getRedis>;
