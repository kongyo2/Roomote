import type { TaskStatusEvent } from '@roomote/types';

export function normalizeTaskStatusEventForClient(
  status: TaskStatusEvent,
): TaskStatusEvent {
  if (
    status.isConnected &&
    (status.phase === 'running' || status.phase === 'waiting_for_user_input')
  ) {
    return status;
  }

  return { ...status, phase: 'idle' };
}
