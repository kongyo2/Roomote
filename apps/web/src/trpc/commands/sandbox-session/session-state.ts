import {
  RunStatus,
  TaskPayloadKind,
  isBootingRunStatus,
  isExitedRunStatus,
} from '@roomote/types';

import type { TaskRunDetail } from '@/lib/server';
import { getTaskRunError } from '@/lib/task-run-errors';

type SessionState =
  | 'interactive'
  | 'booting'
  | 'resuming'
  | 'boot-failed'
  | 'historical';

const HARNESS_MESSAGE_TIMEOUT_MS = 7_000;

export function getSessionState(
  taskRun: TaskRunDetail,
  {
    hasMessages,
    hasHarnessMessages,
    now = Date.now(),
  }: {
    hasMessages: boolean;
    hasHarnessMessages: boolean;
    now?: number;
  },
): SessionState {
  const taskRunStatus = taskRun.status;
  const taskRunError = getTaskRunError(taskRun);

  if (
    !hasMessages &&
    (taskRunStatus === RunStatus.Failed ||
      (taskRunStatus === RunStatus.Canceled && !!taskRunError))
  ) {
    return 'boot-failed';
  }

  if (isExitedRunStatus(taskRunStatus)) {
    return 'historical';
  }

  if (isBootingRunStatus(taskRunStatus)) {
    if (taskRun.payloadKind === TaskPayloadKind.SnapshotResume) {
      return 'resuming';
    }
    return 'booting';
  }

  if (!hasHarnessMessages) {
    const timedOut =
      taskRun.startedAt != null &&
      now - taskRun.startedAt.getTime() >= HARNESS_MESSAGE_TIMEOUT_MS;

    if (!timedOut) {
      if (taskRun.payloadKind === TaskPayloadKind.SnapshotResume) {
        return 'resuming';
      }

      return 'booting';
    }
  }

  return 'interactive';
}

export function isWaitingForFirstHarnessMessage({
  sessionState,
  hasHarnessMessages,
}: {
  sessionState: SessionState;
  hasHarnessMessages: boolean;
}): boolean {
  return (
    !hasHarnessMessages &&
    (sessionState === 'booting' || sessionState === 'resuming')
  );
}

export function shouldPollForFirstHarnessMessage({
  sessionState,
  taskRunStatus,
  hasHarnessMessages,
  hasInitialPrompt,
}: {
  sessionState: SessionState;
  taskRunStatus: RunStatus;
  hasHarnessMessages: boolean;
  hasInitialPrompt: boolean;
}): boolean {
  if (hasHarnessMessages || isExitedRunStatus(taskRunStatus)) {
    return false;
  }

  if (isWaitingForFirstHarnessMessage({ sessionState, hasHarnessMessages })) {
    return true;
  }

  return hasInitialPrompt && sessionState === 'interactive';
}

export function shouldExposeOnboardingEnvironment({
  taskWorkflow,
  taskRunStatus,
  taskRunPhase,
}: {
  taskWorkflow: string | null | undefined;
  taskRunStatus: RunStatus;
  taskRunPhase: string | null;
}): boolean {
  return (
    taskWorkflow === 'setup_onboarding' &&
    (taskRunStatus === RunStatus.Completed ||
      (taskRunStatus === RunStatus.Idle &&
        taskRunPhase === 'waiting_for_prompt'))
  );
}
