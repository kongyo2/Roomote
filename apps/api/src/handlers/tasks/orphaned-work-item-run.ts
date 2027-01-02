import { cancelTaskRunDirect } from '@roomote/db/server';
import { captureTaskSettled } from '@roomote/telemetry/server';

export async function cancelOrphanedWorkItemRunBestEffort(
  runId: number,
): Promise<string> {
  try {
    const canceled = await cancelTaskRunDirect({
      runId,
      error: 'Canceled: work-item launch finalize lost the claim fencing guard',
    });
    if (canceled) {
      void captureTaskSettled(runId, 'canceled');
    }

    return canceled
      ? 'orphaned run canceled'
      : 'orphaned run cancel did not apply (already started or terminal)';
  } catch (error) {
    return `orphaned run cancel failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
}
