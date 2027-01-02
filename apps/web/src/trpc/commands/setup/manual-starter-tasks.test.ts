const mocks = vi.hoisted(() => ({
  enqueueTask: vi.fn(),
  getStatus: vi.fn(),
  schedule: vi.fn(),
}));
vi.mock('../setup-new', () => ({
  getSetupNewStatusCommand: mocks.getStatus,
  startSetupRecommendationsCommand: vi.fn(),
}));
vi.mock('../fast-sessions', () => ({
  scheduleWebFastAgentTurn: mocks.schedule,
  submitFastSessionUserInputCommand: vi.fn(),
}));
vi.mock('@roomote/cloud-agents/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/cloud-agents/server')>()),
  enqueueTask: mocks.enqueueTask,
}));

import { type enqueueTask } from '@roomote/cloud-agents/server';
import {
  db,
  deploymentSettings,
  eq,
  fastAgentConversations,
  getSetupModeChoice,
  inArray,
  sessions,
  sessionTasks,
  setSetupModeChoice,
  taskRuns,
  tasks,
  userFactory,
  users,
} from '@roomote/db/server';
import {
  ALL_REPOSITORIES,
  TaskPayloadKind,
  type SetupMode,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import { getSetupStarterTask } from '@/lib/setup-starter-tasks';
import { registerExclusiveAutomationSettingsDatabaseLock } from '@/testing/exclusive-automation-settings-database-lock';
import { startManualStarterTasksCommand } from './manual-starter-tasks';

registerExclusiveAutomationSettingsDatabaseLock();

const READY_STATUS = {
  setupNewState: {},
  sourceControlSetup: {
    providers: [{ provider: 'github', connected: true, repositoryCount: 1 }],
  },
  computeSetup: { setupSatisfied: true, providers: [] },
};

describe('startManualStarterTasksCommand', () => {
  let auth: UserAuthSuccess;
  let originalSettings: typeof deploymentSettings.$inferSelect | undefined;

  const choose = (mode: SetupMode) =>
    setSetupModeChoice({
      mode,
      chosenAt: new Date().toISOString(),
      setupSessionId: null,
    });
  const readTasks = () =>
    db.select().from(tasks).where(eq(tasks.initiatorUserId, auth.userId));
  async function expectRejectedWithoutTasks(
    promise: Promise<unknown>,
    message: string,
  ) {
    await expect(promise).rejects.toThrow(message);
    expect(mocks.enqueueTask).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getStatus.mockResolvedValue(READY_STATUS);
    const original = await vi.importActual<{
      enqueueTask: typeof enqueueTask;
    }>('@roomote/cloud-agents/server');
    // Real persistence and idempotency, without a queue or model requests.
    // The launch fills in its payload, so it gets a copy of the recorded one.
    mocks.enqueueTask.mockImplementation(
      (input: Parameters<typeof enqueueTask>[0]) => {
        const { task, ...launch } = structuredClone(input);
        return original.enqueueTask(
          {
            ...launch,
            task: {
              ...task,
              computeProvider: 'modal',
              requestedWorkKindDecision: {
                kind: 'unknown',
                source: 'system_default',
              },
            },
          } as Parameters<typeof enqueueTask>[0],
          { enqueue: false, skipEarlyTitleGeneration: true },
        );
      },
    );

    [originalSettings] = await db
      .select()
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    await db
      .delete(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    await db
      .insert(deploymentSettings)
      .values({ id: 'default', setupCompletedAt: null });
    await choose('manual');
    const user = await userFactory.create({ role: 'admin' });
    auth = { userId: user.id, isAdmin: true } as UserAuthSuccess;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const taskIds = (await readTasks()).map(({ id }) => id);
    if (taskIds.length > 0) {
      const links = await db
        .select({ sessionId: sessionTasks.sessionId })
        .from(sessionTasks)
        .where(inArray(sessionTasks.taskId, taskIds));
      await db.delete(taskRuns).where(inArray(taskRuns.taskId, taskIds));
      await db.delete(tasks).where(inArray(tasks.id, taskIds));
      await db.delete(sessions).where(
        inArray(
          sessions.id,
          links.map(({ sessionId }) => sessionId),
        ),
      );
    }
    await db.delete(users).where(eq(users.id, auth.userId));
    await db
      .delete(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    if (originalSettings) {
      await db.insert(deploymentSettings).values(originalSettings);
    }
  });

  const start = (
    taskIds: Parameters<typeof startManualStarterTasksCommand>[1]['taskIds'],
    requestId: string = crypto.randomUUID(),
  ) => startManualStarterTasksCommand(auth, { requestId, taskIds });

  it('is limited to administrators', async () => {
    auth = { ...auth, isAdmin: false } as unknown as UserAuthSuccess;
    await expect(start(['speed-up-ci'])).rejects.toThrow();
    expect(mocks.enqueueTask).not.toHaveBeenCalled();
  });

  it('is rejected once setup is complete', async () => {
    await db
      .update(deploymentSettings)
      .set({ setupCompletedAt: new Date() })
      .where(eq(deploymentSettings.id, 'default'));
    await expectRejectedWithoutTasks(
      start(['speed-up-ci']),
      'Setup is already complete.',
    );
  });

  it('is rejected unless manual setup was chosen', async () => {
    await choose('guided');
    await expectRejectedWithoutTasks(
      start(['speed-up-ci']),
      'Manual setup is not in progress.',
    );
    await db
      .update(deploymentSettings)
      .set({ metadata: {} })
      .where(eq(deploymentSettings.id, 'default'));
    await expectRejectedWithoutTasks(
      start(['speed-up-ci']),
      'Manual setup is not in progress.',
    );
  });

  it('needs a synchronized repository and a sandbox', async () => {
    mocks.getStatus.mockResolvedValue({
      ...READY_STATUS,
      sourceControlSetup: {
        providers: [
          { provider: 'github', connected: true, repositoryCount: 0 },
        ],
      },
    });
    await expectRejectedWithoutTasks(
      start(['speed-up-ci']),
      'Connect source control and sync at least one repository before choosing or starting work.',
    );
    mocks.getStatus.mockResolvedValue({
      ...READY_STATUS,
      computeSetup: { setupSatisfied: false, providers: [] },
    });
    await expectRejectedWithoutTasks(
      start(['speed-up-ci']),
      'Set up a sandbox before starting work.',
    );
  });

  it('starts each selected task once, without a conversation', async () => {
    const requestId = crypto.randomUUID();

    const result = await start(
      ['security-scan', 'speed-up-ci', 'security-scan'],
      requestId,
    );

    expect(result).toEqual([
      { starterTaskId: 'security-scan', taskId: expect.any(String) },
      { starterTaskId: 'speed-up-ci', taskId: expect.any(String) },
    ]);
    expect(mocks.enqueueTask).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueTask).toHaveBeenNthCalledWith(1, {
      task: {
        type: TaskPayloadKind.StandardTask,
        payload: {
          repo: ALL_REPOSITORIES,
          description: getSetupStarterTask('security-scan').prompt,
          launchIdempotencyKey: `setup-starter:${requestId}:security-scan`,
        },
      },
      initiator: { kind: 'user', userId: auth.userId },
      workflow: 'standard',
      surface: 'web',
      trigger: 'manual',
    });
    expect(await readTasks()).toHaveLength(2);
    expect(
      await db
        .select()
        .from(fastAgentConversations)
        .where(eq(fastAgentConversations.userId, auth.userId)),
    ).toEqual([]);
    expect(mocks.schedule).not.toHaveBeenCalled();
    const [settings] = await db
      .select()
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    expect(settings!.setupCompletedAt).toBeNull();
    expect((await getSetupModeChoice())?.mode).toBe('manual');
  });

  it('returns the same task when a request is repeated', async () => {
    const requestId = crypto.randomUUID();
    const first = await start(['speed-up-ci'], requestId);

    expect(await start(['speed-up-ci'], requestId)).toEqual(first);
    expect(await readTasks()).toHaveLength(1);

    expect(await start(['speed-up-ci'])).not.toEqual(first);
    expect(await readTasks()).toHaveLength(2);
  });

  it('reports a failed task and still starts the others', async () => {
    mocks.enqueueTask.mockRejectedValueOnce(new Error('internal cause'));

    expect(await start(['speed-up-ci', 'security-scan'])).toEqual([
      {
        starterTaskId: 'speed-up-ci',
        error: 'This task could not be started.',
      },
      { starterTaskId: 'security-scan', taskId: expect.any(String) },
    ]);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('internal cause'),
    );
  });
});
