import {
  compareAndSetTrustedRunActingUser,
  setTrustedRunActingUser,
} from '@roomote/db/server';

import { logHandlerError } from '../utils';

export async function updateActingUserIdIfNeeded({
  runId,
  currentActingUserId,
  nextActingUserId,
  preserveActor,
}: {
  runId: number;
  currentActingUserId: string | null;
  nextActingUserId: string;
  preserveActor: boolean;
}): Promise<boolean> {
  if (preserveActor || currentActingUserId === nextActingUserId) {
    return false;
  }

  return await compareAndSetTrustedRunActingUser({
    runId: runId,
    expectedUserId: currentActingUserId,
    nextUserId: nextActingUserId,
  });
}

export async function restoreActingUserIdAfterFailedDelivery({
  handlerName,
  runId,
  previousActingUserId,
  attemptedActingUserId,
}: {
  handlerName: 'sendMessageToTask' | 'steerMessageToTask';
  runId: number;
  previousActingUserId: string | null;
  attemptedActingUserId: string;
}): Promise<void> {
  try {
    await compareAndSetTrustedRunActingUser({
      runId: runId,
      expectedUserId: attemptedActingUserId,
      nextUserId: previousActingUserId,
    });
  } catch (error) {
    logHandlerError(
      handlerName,
      `Failed to roll back actingUserId after sandbox delivery failed for run ${runId} ` +
        `(attempted=${attemptedActingUserId}, previous=${previousActingUserId ?? 'null'}): ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function syncActingUserForInboundMessage({
  logContext,
  runId,
  senderUserId,
}: {
  logContext: string;
  runId: number;
  senderUserId: string | null | undefined;
}): Promise<void> {
  if (!senderUserId) {
    return;
  }

  try {
    await setTrustedRunActingUser({ runId: runId, userId: senderUserId });
  } catch (error) {
    logHandlerError(
      logContext,
      `Non-fatal actingUserId sync failure for task run ${runId} ` +
        `(next=${senderUserId}): ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function syncActingUserForQueuedFollowUp({
  runId,
  senderUserId,
}: {
  runId: number;
  senderUserId: string | undefined;
}): Promise<void> {
  if (!senderUserId) {
    return;
  }

  await setTrustedRunActingUser({ runId, userId: senderUserId });
}
