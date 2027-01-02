import { RunStatus } from '@roomote/types';
import { settleSlackLiveTaskCardForRun } from '@roomote/slack';

import { settleTelegramLiveTaskStreamForRun } from '../telegram-live-task-stream';

export async function settleLiveTaskMessageOnExit(
  run: { id: number; taskId: string; payload: unknown },
  status: RunStatus,
  taskTitle?: string | null,
): Promise<void> {
  if (status !== RunStatus.Failed && status !== RunStatus.Canceled) {
    return;
  }

  try {
    await settleSlackLiveTaskCardForRun({
      taskId: run.taskId,
      payload: run.payload,
      status,
      taskTitle,
    });
    await settleTelegramLiveTaskStreamForRun({
      taskId: run.taskId,
      payload: run.payload,
      status,
    });
  } catch (error) {
    console.error(
      `[settleLiveTaskMessageOnExit] Failed for run ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
