const upsertMessageMock = vi.hoisted(() => vi.fn());
const appendVisibleMessagesMock = vi.hoisted(() => vi.fn());
const setOpenCodeSessionMock = vi.hoisted(() => vi.fn());

vi.mock('../fast-agent-conversation-repository', () => ({
  fastAgentConversationRepository: {
    upsertMessage: upsertMessageMock,
    appendVisibleMessages: appendVisibleMessagesMock,
    setOpenCodeSession: setOpenCodeSessionMock,
  },
}));

import {
  postFastAgentAbandonedSetupTurnNotice,
  upsertFastAgentMessage,
} from '../fast-agent-session';

const message = {
  eventId: 'turn-1:user',
  turnId: 'turn-1',
  turnSeq: 0,
  ts: 1,
  eventType: 'roomote_runtime.user_prompt' as const,
  role: 'user' as const,
  contentBlocks: [{ type: 'text' as const, text: 'Hello' }],
  metadata: { visibleInTranscript: true },
  payload: {},
  source: 'slack',
};

describe('upsertFastAgentMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retries one transient canonical database failure', async () => {
    upsertMessageMock
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ initialHumanTurn: true });

    await expect(
      upsertFastAgentMessage({ sessionId: 'session-1', message }),
    ).resolves.toMatchObject({ initialHumanTurn: true });
    expect(upsertMessageMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces a repeated canonical database failure', async () => {
    upsertMessageMock.mockRejectedValue(new Error('database unavailable'));

    await expect(
      upsertFastAgentMessage({ sessionId: 'session-1', message }),
    ).rejects.toThrow('database unavailable');
    expect(upsertMessageMock).toHaveBeenCalledTimes(2);
  });
});

describe('postFastAgentAbandonedSetupTurnNotice', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forgets the native session even when the history append fails', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    upsertMessageMock.mockResolvedValue({ inserted: true });
    appendVisibleMessagesMock.mockRejectedValue(new Error('append failed'));

    await expect(
      postFastAgentAbandonedSetupTurnNotice({
        sessionId: 'session-1',
        turnId: 'turn-1',
      }),
    ).resolves.toBeUndefined();

    expect(setOpenCodeSessionMock).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'session-1',
      openCodeSessionId: null,
    });
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('append failed'),
    );
  });
});
