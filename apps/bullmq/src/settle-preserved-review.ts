import { ACTIVE_TASK_PHASES, RunStatus, type TaskPhase } from '@roomote/types';
import { finalizeGithubPrReviewForExitedRun } from '@roomote/sdk/server';

export async function settleReviewOfPreservedRun(run: {
  id: number;
  status: RunStatus;
  taskPhase: string | null;
}): Promise<void> {
  const turnEnded =
    run.status === RunStatus.Idle
      ? !ACTIVE_TASK_PHASES.has((run.taskPhase ?? '') as TaskPhase)
      : run.status === RunStatus.Running &&
        run.taskPhase === 'waiting_for_prompt';

  if (turnEnded) {
    await finalizeGithubPrReviewForExitedRun(run.id);
  }
}
