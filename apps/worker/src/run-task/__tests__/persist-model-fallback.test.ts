import { persistModelFallback } from '../persist-model-fallback';

const REQUEST = {
  role: 'coding' as const,
  fromModelId: 'provider-a/a',
  toModelId: 'provider-b/b',
  toReasoningEffort: null,
  errorSummary: 'Invalid API key',
  trigger: 'immediate' as const,
  sessionId: 'ses_1',
};
const EXPLORE_REQUEST = { ...REQUEST, role: 'explore' as const };
const PAYLOAD = {
  harnessModelOverrides: { 'opencode-server': 'provider-b/b' },
};

function setup(request: typeof REQUEST | typeof EXPLORE_REQUEST = REQUEST) {
  const applyModelFallback = vi.fn().mockResolvedValue({ status: 'applied' });
  const findFirstById = vi.fn().mockResolvedValue({ payload: PAYLOAD });
  const sleep = vi.fn().mockResolvedValue(undefined);
  const logger = { warn: vi.fn() };

  return {
    applyModelFallback,
    findFirstById,
    sleep,
    logger,
    persist: () =>
      persistModelFallback({
        request,
        runId: 7,
        taskId: 'task-7',
        taskRuns: { applyModelFallback, findFirstById },
        logger,
        sleep,
      }),
  };
}

describe('persistModelFallback', () => {
  it('saves the switch and returns the stored payload', async () => {
    const { applyModelFallback, findFirstById, sleep, persist } = setup();

    await expect(persist()).resolves.toEqual({ saved: true, payload: PAYLOAD });
    expect(applyModelFallback).toHaveBeenCalledExactlyOnceWith({
      runId: 7,
      taskId: 'task-7',
      ...REQUEST,
    });
    expect(findFirstById).toHaveBeenCalledExactlyOnceWith(7);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('does not save again when only the read failed', async () => {
    const { applyModelFallback, findFirstById, sleep, persist } = setup();
    findFirstById.mockRejectedValueOnce(new Error('read failed'));

    await expect(persist()).resolves.toEqual({ saved: true, payload: PAYLOAD });
    expect(applyModelFallback).toHaveBeenCalledTimes(1);
    expect(findFirstById).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[1_000]]);
  });

  it('accepts a repeated save that finds the switch already applied', async () => {
    const { applyModelFallback, persist } = setup();
    applyModelFallback
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce({ status: 'already_applied' });

    await expect(persist()).resolves.toEqual({ saved: true, payload: PAYLOAD });
    expect(applyModelFallback).toHaveBeenCalledTimes(2);
  });

  it('gives up after three failed saves', async () => {
    const { applyModelFallback, findFirstById, sleep, logger, persist } =
      setup();
    applyModelFallback.mockRejectedValue(new Error('unavailable'));

    await expect(persist()).resolves.toEqual({ saved: false, payload: null });
    expect(applyModelFallback).toHaveBeenCalledTimes(3);
    expect(findFirstById).not.toHaveBeenCalled();
    expect(sleep.mock.calls).toEqual([[1_000], [3_000]]);
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      'the failed model',
      REQUEST,
      { harnessModelOverrides: { 'opencode-server': 'provider-a/a' } },
    ],
    [
      'an older id of the failed model',
      { ...REQUEST, fromModelId: 'vercel/spacexai/grok-4.6' },
      { harnessModelOverrides: { 'opencode-server': 'vercel/xai/grok-4.6' } },
    ],
    [
      'the failed subagent model',
      EXPLORE_REQUEST,
      { modelRoleOverrides: { explore: { model: 'provider-a/a' } } },
    ],
  ])(
    'reports no switch when the run still selects %s',
    async (_name, request, payload) => {
      const { applyModelFallback, findFirstById, persist } = setup(request);
      applyModelFallback.mockResolvedValue({ status: 'already_applied' });
      findFirstById.mockResolvedValue({ payload });

      await expect(persist()).resolves.toEqual({ saved: false, payload: null });
      expect(applyModelFallback).toHaveBeenCalledTimes(1);
    },
  );

  it('reports a saved switch whose run could not be reread', async () => {
    const { applyModelFallback, findFirstById, persist } = setup();
    findFirstById
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValue(undefined);

    await expect(persist()).resolves.toEqual({ saved: true, payload: null });
    expect(applyModelFallback).toHaveBeenCalledTimes(1);
    expect(findFirstById).toHaveBeenCalledTimes(3);
  });
});
