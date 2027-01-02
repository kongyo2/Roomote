import type { UserAuthSuccess } from '@/types';

const commands = vi.hoisted(() => ({
  finishSetupCommand: vi.fn(),
  getOrCreateSetupSessionCommand: vi.fn(),
  chooseManualSetupCommand: vi.fn(),
  continueGuidedSetupCommand: vi.fn(),
  startManualStarterTasksCommand: vi.fn(),
}));

vi.mock('../commands/setup/setup-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/setup/setup-mode')>()),
  finishSetupCommand: commands.finishSetupCommand,
  chooseManualSetupCommand: commands.chooseManualSetupCommand,
  continueGuidedSetupCommand: commands.continueGuidedSetupCommand,
}));

vi.mock('../commands/setup/setup-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/setup/setup-session')>()),
  getOrCreateSetupSessionCommand: commands.getOrCreateSetupSessionCommand,
}));

vi.mock('../commands/setup/manual-starter-tasks', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../commands/setup/manual-starter-tasks')
  >()),
  startManualStarterTasksCommand: commands.startManualStarterTasksCommand,
}));

import { appRouter } from './_app';

describe('setup router', () => {
  const auth = {
    success: true,
    userType: 'user',
    userId: 'admin',
    isAdmin: true,
  } as UserAuthSuccess;
  const { setup } = appRouter.createCaller({ auth });
  const starterInput = {
    requestId: '3f0c1f0e-6f0b-4c55-9a53-0d1f6f1f7a10',
    taskIds: ['security-scan' as const],
  };

  beforeEach(() => {
    for (const command of Object.values(commands)) {
      command.mockReset().mockResolvedValue({ success: true });
    }
  });

  it.each([
    {
      procedure: 'complete',
      call: () => setup.complete({ productUpdatesEnabled: true }),
      command: 'finishSetupCommand',
      args: [{ productUpdatesEnabled: true }],
    },
    {
      procedure: 'startGuided',
      call: () => setup.startGuided(),
      command: 'getOrCreateSetupSessionCommand',
      args: [],
    },
    {
      procedure: 'chooseManual',
      call: () => setup.chooseManual(),
      command: 'chooseManualSetupCommand',
      args: [],
    },
    {
      procedure: 'continueGuided',
      call: () => setup.continueGuided(),
      command: 'continueGuidedSetupCommand',
      args: [],
    },
    {
      procedure: 'startStarterTasks',
      call: () => setup.startStarterTasks(starterInput),
      command: 'startManualStarterTasksCommand',
      args: [starterInput],
    },
  ] as const)('$procedure calls $command', async ({ call, command, args }) => {
    await call();

    for (const [name, mock] of Object.entries(commands)) {
      expect(mock.mock.calls).toEqual(
        name === command ? [[expect.objectContaining(auth), ...args]] : [],
      );
    }
  });

  it.each([
    ['no task ids', { taskIds: [] }],
    ['an unknown task id', { taskIds: ['unknown-task' as never] }],
    ['a request id that is not a UUID', { requestId: 'request-1' }],
  ])('startStarterTasks rejects %s', async (_label, override) => {
    await expect(
      setup.startStarterTasks({ ...starterInput, ...override }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(commands.startManualStarterTasksCommand).not.toHaveBeenCalled();
  });
});
