import { RunStatus } from '@roomote/types';
import { and, db, eq, slackInstallations } from '@roomote/db/server';

import {
  buildSlackLiveTaskCardBlocks,
  SLACK_SESSION_LIVE_TASK_CARD_MESSAGES,
} from './live-task-card-blocks';
import {
  buildSlackLiveTaskTitle,
  getSlackLiveTaskStreamData,
} from './live-task-stream';
import { SlackNotifier } from './slack-notifier';

export type SlackLiveTaskCardRenderStatus =
  | 'in_progress'
  | 'complete'
  | 'error';

export interface SlackLiveTaskCardRenderResult {
  card: boolean;
  updated: boolean;
}

function payloadUsesLiveTaskStream(payload: unknown): boolean {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    (payload as { liveTaskStream?: unknown }).liveTaskStream === true
  );
}

export async function renderSlackLiveTaskCard(input: {
  taskId: string;
  status: SlackLiveTaskCardRenderStatus;
  details?: string;
  output?: string;
  taskTitle?: string | null;
}): Promise<SlackLiveTaskCardRenderResult> {
  const data = await getSlackLiveTaskStreamData(input.taskId);
  if (!data) {
    return { card: false, updated: false };
  }

  const installation = await db.query.slackInstallations.findFirst({
    where: and(
      eq(slackInstallations.isActive, true),
      eq(slackInstallations.teamId, data.teamId),
    ),
    columns: { botAccessToken: true },
  });
  if (!installation?.botAccessToken) {
    return { card: false, updated: false };
  }

  const taskTitle = input.taskTitle?.trim();
  const updated = await new SlackNotifier(
    installation.botAccessToken,
  ).updateMessage({
    channel: data.channel,
    ts: data.messageTs,
    message: buildSlackLiveTaskCardBlocks({
      taskUpdateId: data.taskUpdateId,
      title: taskTitle ? buildSlackLiveTaskTitle(taskTitle) : data.title,
      status: input.status,
      ...(input.details ? { details: input.details } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...(data.taskUrl ? { taskUrl: data.taskUrl } : {}),
    }),
  });

  return { card: true, updated };
}

export async function settleSlackLiveTaskCardForRun(input: {
  taskId: string;
  payload: unknown;
  status: RunStatus.Failed | RunStatus.Canceled;
  taskTitle?: string | null;
}): Promise<void> {
  if (!payloadUsesLiveTaskStream(input.payload)) {
    return;
  }

  try {
    await renderSlackLiveTaskCard({
      taskId: input.taskId,
      status: 'error',
      output:
        input.status === RunStatus.Canceled
          ? SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.canceled
          : SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.failed,
      taskTitle: input.taskTitle,
    });
  } catch (error) {
    console.error(
      `[settleSlackLiveTaskCard] Failed to settle the task card for task ${input.taskId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
