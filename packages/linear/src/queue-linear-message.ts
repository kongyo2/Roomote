import { getRedis } from '@roomote/redis';

import type { AgentSessionEventPayload, LinearSessionMessage } from './types';

const LINEAR_MESSAGE_QUEUE_PREFIX = 'linear:messages:';
const LINEAR_MESSAGE_QUEUE_TTL = 60 * 60;

function escapeForLog(value: string): string {
  return value.replace(/[\r\n]/g, '\\n');
}

export async function queueLinearMessage(
  runId: number,
  sessionId: string,
  payload: AgentSessionEventPayload,
  userId?: string,
): Promise<boolean> {
  const message: LinearSessionMessage = {
    sessionId,
    organizationId: payload.organizationId,
    action: payload.action,
    payload,
    userId,
    timestamp: Date.now(),
  };

  const redis = getRedis();
  const key = `${LINEAR_MESSAGE_QUEUE_PREFIX}${runId}`;

  await redis.rpush(key, JSON.stringify(message));

  await redis.expire(key, LINEAR_MESSAGE_QUEUE_TTL);

  console.log(
    `[queueLinearMessage] Queued message for task run ${runId} (session ${escapeForLog(sessionId)})`,
  );

  return true;
}

export async function prependLinearMessages(
  runId: number,
  messages: LinearSessionMessage[],
): Promise<void> {
  if (messages.length === 0) {
    return;
  }

  const redis = getRedis();
  const key = `${LINEAR_MESSAGE_QUEUE_PREFIX}${runId}`;
  const multi = redis.multi();

  for (const message of [...messages].reverse()) {
    multi.lpush(key, JSON.stringify(message));
  }

  multi.expire(key, LINEAR_MESSAGE_QUEUE_TTL);
  await multi.exec();

  console.log(
    `[prependLinearMessages] Requeued ${messages.length} message(s) for task run ${runId}`,
  );
}

export async function clearLinearMessageQueue(runId: number): Promise<void> {
  const redis = getRedis();
  const key = `${LINEAR_MESSAGE_QUEUE_PREFIX}${runId}`;
  await redis.del(key);
  console.log(`[clearLinearMessageQueue] Cleared queue for task run ${runId}`);
}
