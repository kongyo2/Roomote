import {
  renderSlackLiveTaskCard,
  type SlackLiveTaskCardRenderResult,
  type SlackLiveTaskCardRenderStatus,
} from '@roomote/slack';
import { db, eq, taskRuns } from '@roomote/db/server';
import { getCommunicationProviderFromTaskPayload } from '@roomote/types';

import { renderTelegramLiveTaskStream } from '../telegram-live-task-stream';

export async function renderSlackLiveTaskCardForRun(
  runId: number,
  input: {
    status: SlackLiveTaskCardRenderStatus;
    details?: string;
    output?: string;
  },
): Promise<SlackLiveTaskCardRenderResult> {
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
    columns: { taskId: true, payload: true },
    with: { task: { columns: { title: true } } },
  });
  if (!run) {
    return { card: false, updated: false };
  }

  if (getCommunicationProviderFromTaskPayload(run.payload) === 'telegram') {
    return renderTelegramLiveTaskStream({
      taskId: run.taskId,
      status: input.status,
      ...(input.details ? { details: input.details } : {}),
      ...(input.output ? { output: input.output } : {}),
    });
  }

  return renderSlackLiveTaskCard({
    taskId: run.taskId,
    status: input.status,
    ...(input.details ? { details: input.details } : {}),
    ...(input.output ? { output: input.output } : {}),
    taskTitle: run.task?.title,
  });
}
