import { db } from '@roomote/db/server';

import { SLACK_TASK_REPLY_SYNC_TOLERANCE_MS } from '../constants.js';

async function getLatestTaskRunTaskMessage(
  runId: number,
): Promise<{ ts: number } | null> {
  const latestMessage = await db.query.taskMessages.findFirst({
    where: (taskMessages, { eq }) => eq(taskMessages.runId, runId),
    orderBy: (taskMessages, { desc }) => [
      desc(taskMessages.ts),
      desc(taskMessages.createdAt),
    ],
    columns: { ts: true },
  });

  return latestMessage ? { ts: latestMessage.ts } : null;
}

function slackTimestampToMs(ts: string): number | null {
  const parsed = Number(ts);

  if (!Number.isFinite(parsed)) {
    return null;
  }

  return parsed * 1000;
}

export async function getIsSlackDiverged(params: {
  runId: number;
  trackedBotReply: { ts: string; text: string; outOfBand?: boolean } | null;
}): Promise<boolean> {
  const { runId, trackedBotReply } = params;

  if (!trackedBotReply) {
    return true;
  }

  if (trackedBotReply.outOfBand) {
    return true;
  }

  const trackedBotReplyTs = slackTimestampToMs(trackedBotReply.ts);

  if (trackedBotReplyTs === null) {
    return true;
  }

  const latestTaskMessage = await getLatestTaskRunTaskMessage(runId);

  if (latestTaskMessage === null) {
    return true;
  }

  return (
    latestTaskMessage.ts >
    trackedBotReplyTs + SLACK_TASK_REPLY_SYNC_TOLERANCE_MS
  );
}
