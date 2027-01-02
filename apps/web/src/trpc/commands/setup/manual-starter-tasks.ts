import { enqueueTask } from '@roomote/cloud-agents/server';
import {
  db,
  deploymentSettings,
  eq,
  getSetupModeChoice,
} from '@roomote/db/server';
import {
  formatErrorForLog,
  resolveFastAgentLaunchWorkspace,
  TaskPayloadKind,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import {
  getSetupStarterTask,
  type SetupStarterTaskId,
} from '@/lib/setup-starter-tasks';
import {
  assertSetupStarterWorkReady,
  SETUP_ALREADY_COMPLETE_MESSAGE,
} from './setup-session';
import { assertAdmin } from './shared';

type ManualStarterTaskResult =
  | { starterTaskId: SetupStarterTaskId; taskId: string }
  | { starterTaskId: SetupStarterTaskId; error: string };

async function assertManualSetupInProgress(): Promise<void> {
  const settings = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, 'default'),
    columns: { setupCompletedAt: true },
  });
  if (settings?.setupCompletedAt) {
    throw new Error(SETUP_ALREADY_COMPLETE_MESSAGE);
  }
  if ((await getSetupModeChoice())?.mode !== 'manual') {
    throw new Error('Manual setup is not in progress.');
  }
}

/**
 * Start the selected starter tasks directly, without a conversation that
 * would first use the inference provider to decide on them. Repeating a
 * request id returns the tasks it already started and starts the others.
 */
export async function startManualStarterTasksCommand(
  auth: UserAuthSuccess,
  input: { requestId: string; taskIds: SetupStarterTaskId[] },
): Promise<ManualStarterTaskResult[]> {
  assertAdmin(auth);
  await assertManualSetupInProgress();
  await assertSetupStarterWorkReady(auth, { requireCompute: true });

  const results: ManualStarterTaskResult[] = [];
  for (const starterTaskId of new Set(input.taskIds)) {
    try {
      const { taskId } = await enqueueTask({
        task: {
          type: TaskPayloadKind.StandardTask,
          payload: {
            ...resolveFastAgentLaunchWorkspace(null),
            description: getSetupStarterTask(starterTaskId).prompt,
            launchIdempotencyKey: `setup-starter:${input.requestId}:${starterTaskId}`,
          },
        },
        initiator: { kind: 'user', userId: auth.userId },
        workflow: 'standard',
        surface: 'web',
        trigger: 'manual',
      });
      results.push({ starterTaskId, taskId });
    } catch (error) {
      console.error(
        `[Setup] Failed to start starter task ${starterTaskId}: ${formatErrorForLog(error)}`,
      );
      results.push({ starterTaskId, error: 'This task could not be started.' });
    }
  }
  return results;
}
