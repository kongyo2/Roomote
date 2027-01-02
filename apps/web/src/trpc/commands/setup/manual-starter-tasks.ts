import { enqueueTask } from '@roomote/cloud-agents/server';
import {
  and,
  db,
  deploymentSettings,
  desc,
  eq,
  getSetupModeChoice,
  isNull,
  sql,
  taskRuns,
  tasks,
} from '@roomote/db/server';
import {
  formatErrorForLog,
  normalizeSetupNewSetupSession,
  normalizeSetupNewState,
  resolveFastAgentLaunchWorkspace,
  TaskPayloadKind,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import {
  getSetupStarterTask,
  SETUP_STARTER_TASK_IDS,
  type SetupStarterTaskId,
} from '@/lib/setup-starter-tasks';
import {
  assertSetupStarterWorkReady,
  SETUP_ALREADY_COMPLETE_MESSAGE,
  SETUP_SESSION_ADVISORY_LOCK,
} from './setup-session';
import { assertAdmin } from './shared';

/** Followed by the request id and the starter task id. */
const LAUNCH_KEY_PREFIX = 'setup-starter:';

type StartedStarterTask = { starterTaskId: SetupStarterTaskId; taskId: string };
type ManualStarterTaskResult =
  | StartedStarterTask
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
 * The newest task of every starter task that the checklist has started,
 * except canceled and deleted ones, which may be started again.
 */
export async function listStartedStarterTasksCommand(
  auth: UserAuthSuccess,
): Promise<StartedStarterTask[]> {
  assertAdmin(auth);
  const launchKey = sql<string>`${taskRuns.payload}->>'launchIdempotencyKey'`;
  const runs = await db
    .select({ taskId: taskRuns.taskId, launchKey })
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        sql`${launchKey} LIKE ${`${LAUNCH_KEY_PREFIX}%`}`,
        isNull(taskRuns.canceledAt),
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(desc(taskRuns.id));
  return SETUP_STARTER_TASK_IDS.flatMap((starterTaskId) => {
    const run = runs.find((run) => run.launchKey.endsWith(`:${starterTaskId}`));
    return run ? [{ starterTaskId, taskId: run.taskId }] : [];
  });
}

/**
 * Remove started tasks from the selection that waits in guided setup, so that
 * returning there does not start them again.
 */
async function removeFromGuidedSelection(
  startedIds: SetupStarterTaskId[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${SETUP_SESSION_ADVISORY_LOCK}))`,
    );
    const [settings] = await tx
      .select({ setupNewState: deploymentSettings.setupNewState })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'))
      .limit(1)
      .for('update');
    const state = normalizeSetupNewState(settings?.setupNewState ?? {});
    const setupSession = normalizeSetupNewSetupSession(state.setupSession);
    const selection = setupSession?.starterTaskSelection;
    if (!setupSession || !selection) return;
    const taskIds = selection.taskIds.filter((id) => !startedIds.includes(id));
    if (taskIds.length === selection.taskIds.length) return;
    await tx
      .update(deploymentSettings)
      .set({
        setupNewState: {
          ...state,
          setupSession: {
            ...setupSession,
            starterTaskSelection: { ...selection, taskIds },
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(deploymentSettings.id, 'default'));
  });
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
            launchIdempotencyKey: `${LAUNCH_KEY_PREFIX}${input.requestId}:${starterTaskId}`,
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

  const startedIds = results.flatMap((result) =>
    'taskId' in result ? [result.starterTaskId] : [],
  );
  if (startedIds.length > 0) {
    try {
      await removeFromGuidedSelection(startedIds);
    } catch (error) {
      // The tasks are running, so the caller still has to learn about them.
      console.error(
        `[Setup] Failed to update the selected starter tasks: ${formatErrorForLog(error)}`,
      );
    }
  }
  return results;
}
