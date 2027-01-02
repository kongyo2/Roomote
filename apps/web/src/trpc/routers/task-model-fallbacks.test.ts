import type { UserAuthSuccess } from '@/types';

const { updateModelFallbackConfigCommand } = vi.hoisted(() => ({
  updateModelFallbackConfigCommand: vi.fn(),
}));

vi.mock('../commands/task-models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/task-models')>()),
  updateModelFallbackConfigCommand,
}));

import { appRouter } from './_app';

describe('updateFallbacks input', () => {
  const caller = appRouter.createCaller({
    auth: {
      success: true,
      userType: 'user',
      userId: 'admin',
      isAdmin: true,
    } as UserAuthSuccess,
  });
  const entries = Array.from({ length: 6 }, (_, index) => ({
    modelId: `openai/model-${index}`,
    reasoningEffort: index === 0 ? ('high' as const) : null,
  }));

  beforeEach(() => {
    updateModelFallbackConfigCommand.mockReset().mockResolvedValue({});
  });

  it.each([
    ['a list', entries.slice(0, 5)],
    ['a single entry from an older page', entries[0]!],
  ])('passes %s to the command', async (_label, coding) => {
    const input = { enabled: true, roles: { coding } };

    await caller.taskModels.updateFallbacks(input);

    expect(updateModelFallbackConfigCommand).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin' }),
      input,
    );
  });

  it.each([
    ['an empty list', []],
    ['more than five entries', entries],
  ])('rejects %s', async (_label, coding) => {
    await expect(
      caller.taskModels.updateFallbacks({ enabled: true, roles: { coding } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(updateModelFallbackConfigCommand).not.toHaveBeenCalled();
  });
});
