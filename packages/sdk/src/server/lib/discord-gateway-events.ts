import { Queue } from 'bullmq';

import type { DiscordGatewayEvent } from '@roomote/communication/discord-event';
import { getRedis } from '@roomote/redis';

export const DISCORD_GATEWAY_EVENTS_QUEUE_NAME = 'discord-gateway-events';
const MAX_DISCORD_GATEWAY_EVENT_REDELIVERY_GENERATIONS = 100;

let discordGatewayEventsQueue: Queue<DiscordGatewayEvent> | null = null;

function getDiscordGatewayEventsQueue(): Queue<DiscordGatewayEvent> {
  if (!discordGatewayEventsQueue) {
    discordGatewayEventsQueue = new Queue<DiscordGatewayEvent>(
      DISCORD_GATEWAY_EVENTS_QUEUE_NAME,
      {
        connection: getRedis(),
        defaultJobOptions: {
          attempts: 9,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: { age: 3600, count: 1_000 },
          removeOnFail: { age: 7 * 24 * 3600, count: 1_000 },
        },
      },
    );
  }

  return discordGatewayEventsQueue;
}

function discordGatewayEventJobId(event: DiscordGatewayEvent): string {
  return [
    'discord-gateway-event',
    encodeURIComponent(event.eventType),
    encodeURIComponent(event.eventId),
  ].join('-');
}

async function discordGatewayEventRedeliveryJobId(
  queue: Queue<DiscordGatewayEvent>,
  jobId: string,
): Promise<string> {
  const originalJob = await queue.getJob(jobId);
  if (!originalJob || (await originalJob.getState()) !== 'failed') {
    return jobId;
  }

  for (
    let generation = 1;
    generation <= MAX_DISCORD_GATEWAY_EVENT_REDELIVERY_GENERATIONS;
    generation += 1
  ) {
    const redeliveryJobId = `${jobId}-redelivery-${generation}`;
    const redeliveryJob = await queue.getJob(redeliveryJobId);
    if (!redeliveryJob || (await redeliveryJob.getState()) !== 'failed') {
      return redeliveryJobId;
    }
  }

  throw new Error(
    `Discord gateway event ${jobId} exceeded ${MAX_DISCORD_GATEWAY_EVENT_REDELIVERY_GENERATIONS} retained redelivery generations`,
  );
}

export async function enqueueDiscordGatewayEvent(
  event: DiscordGatewayEvent,
): Promise<{ jobId: string }> {
  const queue = getDiscordGatewayEventsQueue();
  const jobId = await discordGatewayEventRedeliveryJobId(
    queue,
    discordGatewayEventJobId(event),
  );
  await queue.add('process-discord-gateway-event', event, {
    jobId,
  });
  return { jobId };
}
