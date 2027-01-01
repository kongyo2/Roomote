import type { SetupNewState } from './setup-new';
import { normalizeSetupNewState } from './setup-new';

describe('normalizeSetupNewState', () => {
  it('clears removed auth providers from persisted state', () => {
    const state = normalizeSetupNewState({
      authProvider: 'discord',
    } as unknown as Partial<SetupNewState>);

    expect(state.authProvider).toBeNull();
  });

  it('defaults missing selected model state for older persisted setup data', () => {
    const state = normalizeSetupNewState({
      selectedRepositoryIds: ['repo-1'],
    } as Partial<SetupNewState>);

    expect(state.selectedModelId).toBeNull();
  });
});

import {
  createSetupNewSetupSession,
  normalizeSetupNewSetupSession,
} from './setup-new';

describe('setup-session metadata', () => {
  it('adds pending discovery only to new sessions and preserves continuation on resume', () => {
    const session = createSetupNewSetupSession({ sessionId: 'session' });
    expect(
      normalizeSetupNewSetupSession(session)?.integrationDiscoveryCompletedAt,
    ).toBeNull();
    expect(
      normalizeSetupNewSetupSession(session)?.sourceControlSkippedAt,
    ).toBeNull();
    const completedAt = '2026-09-09T12:00:00.000Z';
    expect(
      normalizeSetupNewSetupSession({
        ...session,
        integrationDiscoveryCompletedAt: completedAt,
      })?.integrationDiscoveryCompletedAt,
    ).toBe(completedAt);
    const { integrationDiscoveryCompletedAt: _, ...legacy } = session;
    expect(normalizeSetupNewSetupSession(legacy)).not.toHaveProperty(
      'integrationDiscoveryCompletedAt',
    );
    const { sourceControlSkippedAt: __, ...olderSession } = session;
    expect(normalizeSetupNewSetupSession(olderSession)).not.toHaveProperty(
      'sourceControlSkippedAt',
    );
  });
  it('normalizes state without setup-session metadata to null', () => {
    const state = normalizeSetupNewState({});

    expect(state.setupSession).toBeNull();
  });

  it('preserves a valid persisted setup session', () => {
    const session = createSetupNewSetupSession({
      sessionId: '11111111-1111-4111-8111-111111111111',
      startedAt: '2026-08-29T00:00:00.000Z',
    });
    const state = normalizeSetupNewState({
      setupSession: {
        ...session,
        starterTaskSelection: {
          requestId: 'request-1',
          taskIds: ['speed-up-ci', 'address-todos', 'not-real'],
          selectedAt: '2026-08-29T00:01:00.000Z',
        },
      },
    } as Partial<SetupNewState>);

    expect(state.setupSession?.sessionId).toBe(session.sessionId);
    expect(state.setupSession?.startedAt).toBe(session.startedAt);
    expect(state.setupSession?.starterTaskSelection).toEqual({
      requestId: 'request-1',
      taskIds: ['speed-up-ci', 'address-todos'],
      selectedAt: '2026-08-29T00:01:00.000Z',
    });
  });

  it('preserves empty starter selections and source-control declines', () => {
    const selectedAt = '2026-08-29T00:01:00.000Z';
    const sourceControlSkippedAt = '2026-08-29T00:00:30.000Z';
    const normalized = normalizeSetupNewSetupSession({
      workflowVersion: 1,
      sessionId: 'abc',
      startedAt: '2026-08-29T00:00:00.000Z',
      sourceControlSkippedAt,
      starterTaskSelection: {
        requestId: 'request-1',
        taskIds: [],
        selectedAt,
      },
    });

    expect(normalized).toMatchObject({
      sourceControlSkippedAt,
      starterTaskSelection: {
        requestId: 'request-1',
        taskIds: [],
        selectedAt,
      },
    });
    const session = createSetupNewSetupSession({
      sessionId: '11111111-1111-4111-8111-111111111111',
      startedAt: '2026-08-29T00:00:00.000Z',
    });

    expect(
      normalizeSetupNewSetupSession({
        ...session,
        starterTaskSelection: {
          requestId: 'manual-request',
          taskIds: [],
          selectedAt: '2026-08-29T00:01:00.000Z',
        },
      })?.starterTaskSelection,
    ).toEqual({
      requestId: 'manual-request',
      taskIds: [],
      selectedAt: '2026-08-29T00:01:00.000Z',
    });
    expect(
      normalizeSetupNewSetupSession({
        ...session,
        starterTaskSelection: {
          requestId: 'invalid-request',
          taskIds: ['not-real'],
          selectedAt: '2026-08-29T00:01:00.000Z',
        },
      })?.starterTaskSelection,
    ).toBeNull();
  });

  it('keeps a valid session with no starter selection', () => {
    const normalized = normalizeSetupNewSetupSession({
      sessionId: 'abc',
      startedAt: '2026-08-29T00:00:00.000Z',
      starterTaskSelection: null,
    });

    expect(normalized).toEqual({
      workflowVersion: 1,
      sessionId: 'abc',
      startedAt: '2026-08-29T00:00:00.000Z',
      starterTaskSelection: null,
    });
  });

  it('preserves a persisted workflow version for in-progress sessions', () => {
    const normalized = normalizeSetupNewSetupSession({
      workflowVersion: 2,
      sessionId: 'abc',
      startedAt: '2026-08-29T00:00:00.000Z',
      starterTaskSelection: null,
    });

    expect(normalized?.workflowVersion).toBe(2);
  });

  it('returns null for malformed or partially written setup session values', () => {
    expect(normalizeSetupNewSetupSession(null)).toBeNull();
    expect(
      normalizeSetupNewSetupSession({ sessionId: 'only-session' }),
    ).toBeNull();
    expect(normalizeSetupNewSetupSession('garbage')).toBeNull();
    expect(
      normalizeSetupNewState({
        setupSession: { sessionId: 'missing-started-at' },
      } as unknown as Partial<SetupNewState>).setupSession,
    ).toBeNull();
  });
});

import {
  normalizeSetupModeChoice,
  resolveSetupProgressMode,
  SETUP_MODES,
} from './setup-new';

describe('normalizeSetupModeChoice', () => {
  const chosenAt = '2026-09-09T12:00:00.000Z';

  it.each(SETUP_MODES)('preserves a stored %s choice', (mode) => {
    const choice = { mode, chosenAt, setupSessionId: 'session' };

    expect(normalizeSetupModeChoice(choice)).toEqual(choice);
  });

  it('drops keys that are not part of the choice', () => {
    expect(
      normalizeSetupModeChoice({
        mode: 'manual',
        chosenAt,
        setupSessionId: null,
        extra: true,
      }),
    ).toEqual({ mode: 'manual', chosenAt, setupSessionId: null });
  });

  it.each([undefined, null, 42, {}, ''])(
    'reads the session id %j as no linked session',
    (setupSessionId) => {
      expect(
        normalizeSetupModeChoice({ mode: 'manual', chosenAt, setupSessionId }),
      ).toEqual({ mode: 'manual', chosenAt, setupSessionId: null });
    },
  );

  it.each([
    ['nothing stored', undefined],
    ['null', null],
    ['a bare mode', 'manual'],
    ['an array', [{ mode: 'manual', chosenAt }]],
    ['a missing mode', { chosenAt }],
    ['an unknown mode', { mode: 'automatic', chosenAt }],
    ['a derived mode', { mode: 'completed', chosenAt }],
    ['a missing time', { mode: 'manual' }],
    ['an invalid time', { mode: 'manual', chosenAt: 'yesterday' }],
    ['a non-string time', { mode: 'manual', chosenAt: 1 }],
  ])('returns null for %s', (_label, value) => {
    expect(normalizeSetupModeChoice(value)).toBeNull();
  });
});

describe('resolveSetupProgressMode', () => {
  it.each([
    // choice, live session, expected
    [null, false, 'choice'],
    [null, true, 'guided'],
    ['guided', false, 'choice'],
    ['guided', true, 'guided'],
    ['manual', false, 'manual'],
    ['manual', true, 'manual'],
    ['finished', false, 'choice'],
    ['finished', true, 'guided'],
  ] as const)(
    'derives the mode for choice %s and live session %s as %s',
    (mode, hasLiveSetupSession, expected) => {
      const choice = mode ? { mode } : null;

      expect(
        resolveSetupProgressMode({
          setupCompleted: false,
          choice,
          hasLiveSetupSession,
        }),
      ).toBe(expected);
      expect(
        resolveSetupProgressMode({
          setupCompleted: true,
          choice,
          hasLiveSetupSession,
        }),
      ).toBe('completed');
    },
  );
});
