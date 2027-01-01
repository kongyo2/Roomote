import { ACTIVE_TASK_PHASES, RunStatus, type TaskPhase } from '@roomote/types';
import { finalizeGithubPrReviewForExitedRun } from '@roomote/sdk/server';

/**
 * Settles the GitHub review of a run that standby or a snapshot just completed.
 * `status` and `taskPhase` are the values from before the completion. A run
 * preserved mid-turn is skipped: it can still publish its result after a
 * resume, and a completed check would no longer accept that result.
 */
export async function settleReviewOfPreservedRun(run: {
  id: number;
  status: RunStatus;
  taskPhase: string | null;
}): Promise<void> {
  // The run turns Idle when its first turn completes. Until then only
  // `waiting_for_prompt` says that no turn is under way; later turns keep the
  // Idle status and are visible in the phase alone.
  const turnEnded =
    run.status === RunStatus.Idle
      ? !ACTIVE_TASK_PHASES.has((run.taskPhase ?? '') as TaskPhase)
      : run.status === RunStatus.Running &&
        run.taskPhase === 'waiting_for_prompt';

  if (turnEnded) {
    await finalizeGithubPrReviewForExitedRun(run.id);
  }
}
