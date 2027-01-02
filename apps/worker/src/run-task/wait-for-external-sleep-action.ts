import pWaitFor from 'p-wait-for';

import {
  isExitedRunStatus,
  isSleepCheckManagedComputeProvider,
  isTaskResumeCapableComputeProvider,
  isResumableTaskPayloadKind,
} from '@roomote/types';
import { type DequeuedTaskRun, sdk } from '@roomote/sdk/client';

import type { HarnessLogger } from '../logging';
import {
  AUTO_SNAPSHOT_TIMEOUT_MS,
  SNAPSHOT_POLL_INTERVAL_MS,
} from '../commands/snapshot';

const EXTERNAL_SLEEP_ACTION_REQUEST_GRACE_MS = 60 * 1_000;

interface WaitForExternalSleepActionOptions {
  taskRun: DequeuedTaskRun['taskRun'];
  logger: HarnessLogger;
}

interface SleepActionResult {
  claimed: boolean;
  completed: boolean;
}

export async function waitForExternalSleepAction({
  taskRun,
  logger,
}: WaitForExternalSleepActionOptions): Promise<SleepActionResult> {
  if (!isSleepCheckManagedComputeProvider(taskRun.vendor)) {
    return { claimed: false, completed: false };
  }

  if (!taskRun.machineId) {
    logger.warn(
      `[waitForExternalSleepAction] No machineId for job ${taskRun.id}, skipping sleep handoff`,
    );

    return { claimed: false, completed: false };
  }

  const isResumable =
    isResumableTaskPayloadKind(taskRun.payloadKind) &&
    isTaskResumeCapableComputeProvider(taskRun.vendor);
  let sleepRequested = false;

  try {
    logger.info(
      `[waitForExternalSleepAction] Waiting for BullMQ to claim sleep action for job ${taskRun.id} (grace ${EXTERNAL_SLEEP_ACTION_REQUEST_GRACE_MS / 1000}s)`,
    );

    await pWaitFor(
      async () => {
        const updatedRun = await sdk.taskRuns.findRuntimeStateById(taskRun.id);

        if (!updatedRun) {
          return false;
        }

        if (updatedRun.snapshotFailedAt) {
          throw new Error(
            updatedRun.error ??
              `Snapshot failed for job ${taskRun.id} before completion`,
          );
        }

        sleepRequested =
          sleepRequested ||
          Boolean(updatedRun.sleepRequestedAt) ||
          Boolean(updatedRun.snapshotCreatedAt);

        return sleepRequested;
      },
      {
        interval: SNAPSHOT_POLL_INTERVAL_MS,
        timeout: EXTERNAL_SLEEP_ACTION_REQUEST_GRACE_MS,
      },
    );
  } catch (error) {
    logger.warn(
      `[waitForExternalSleepAction] Sleep handoff failed for job ${taskRun.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return { claimed: false, completed: false };
  }

  logger.info(
    `[waitForExternalSleepAction] Sleep action observed for job ${taskRun.id}; waiting for BullMQ to finish`,
  );

  try {
    await pWaitFor(
      async () => {
        const updatedRun = await sdk.taskRuns.findRuntimeStateById(taskRun.id);

        if (!updatedRun) {
          return false;
        }

        if (updatedRun.snapshotFailedAt) {
          throw new Error(
            updatedRun.error ??
              `Snapshot failed for job ${taskRun.id} before completion`,
          );
        }

        if (isResumable) {
          return Boolean(updatedRun.snapshotCreatedAt);
        }

        return isExitedRunStatus(updatedRun.status);
      },
      {
        interval: SNAPSHOT_POLL_INTERVAL_MS,
        timeout: AUTO_SNAPSHOT_TIMEOUT_MS,
      },
    );

    logger.info(
      `[waitForExternalSleepAction] Sleep action completed for job ${taskRun.id}`,
    );

    return { claimed: true, completed: true };
  } catch (error) {
    logger.warn(
      `[waitForExternalSleepAction] Sleep action failed or timed out for job ${taskRun.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return { claimed: true, completed: false };
}
