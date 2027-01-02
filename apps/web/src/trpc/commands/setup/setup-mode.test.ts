const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  captureEvent: vi.fn(),
  enqueueTask: vi.fn(),
  requestStop: vi.fn(),
  schedule: vi.fn(),
}));
vi.mock('next/server', () => ({ after: mocks.after }));
vi.mock('../fast-sessions', () => ({
  scheduleWebFastAgentTurn: mocks.schedule,
  submitFastSessionUserInputCommand: vi.fn(),
}));
vi.mock('@roomote/cloud-agents/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/cloud-agents/server')>()),
  enqueueTask: mocks.enqueueTask,
  requestFastAgentTurnStop: mocks.requestStop,
}));
vi.mock('@roomote/sdk/server/request-instance-ping', () => ({
  requestInstancePing: vi.fn(async () => undefined),
  requestBrainBackfill: vi.fn(async () => undefined),
}));
vi.mock('@roomote/telemetry/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/telemetry/server')>()),
  captureEvent: mocks.captureEvent,
  captureActivationSetupCompleted: vi.fn(),
}));

import {
  saveFastAgentModelSelection,
  switchFastAgentConversationModel,
} from '@roomote/cloud-agents/server';
import {
  automations,
  db,
  deploymentSettings,
  ensureSessionForFastConversation,
  eq,
  fastAgentConversations,
  fastAgentMessages,
  fastAgentParentEvents,
  getSetupModeChoice,
  sessions,
  setSetupModeChoice,
  userFactory,
  users,
} from '@roomote/db/server';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  DEFAULT_TASK_MODEL_ID,
  MODEL_FALLBACK_NOTICE_PAYLOAD_KEY,
  createSetupNewSetupSession,
  normalizeSetupNewState,
} from '@roomote/types';

import type { UserAuthSuccess } from '@/types';
import { registerExclusiveAutomationSettingsDatabaseLock } from '@/testing/exclusive-automation-settings-database-lock';
import { completeSetupCommand } from './index';
import { reconcileSetupPlatformEvents } from './setup-session';
import {
  chooseManualSetupCommand,
  continueGuidedSetupCommand,
  finishSetupCommand,
  mayTurnBeExecuting,
} from './setup-mode';

registerExclusiveAutomationSettingsDatabaseLock();

const MINUTE_MS = 60_000;
const fromNow = (ms: number) => new Date(Date.now() + ms);

describe('mayTurnBeExecuting', () => {
  const now = new Date('2026-01-02T00:00:00.000Z');
  const past = new Date(now.getTime() - 1);
  const future = new Date(now.getTime() + 1);

  it.each([
    ['never started', 0, null, null, false],
    ['claimed by a live owner', 0, future, null, true],
    ['claimed again after a retry', 1, future, future, true],
    ['claim released or expired before an attempt', 0, past, null, false],
    ['claim that ends now', 0, now, null, false],
    ['attempted by the worker without a claim', 1, null, null, true],
    ['resumed with its elapsed retry time kept', 1, null, past, true],
    ['retry due now', 1, null, now, true],
    ['parked for a later retry', 1, null, future, false],
    ['parked by its first owner', 0, null, future, false],
    ['parked by its first owner and due', 0, null, past, false],
  ])('%s', (_name, attempts, claimedUntil, retryAt, expected) => {
    expect(mayTurnBeExecuting({ attempts, claimedUntil, retryAt }, now)).toBe(
      expected,
    );
  });
});

describe('setup mode commands', () => {
  let auth: UserAuthSuccess;
  let conversationId: string;
  let identity: {
    surface: 'web';
    workspaceId: string;
    conversationId: string;
  };
  let sessionId: string;
  let originalSettings: typeof deploymentSettings.$inferSelect | undefined;
  let originalReview: typeof automations.$inferSelect | undefined;

  async function readSettings() {
    const [row] = await db
      .select()
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    return row!;
  }
  async function readReview() {
    const [row] = await db
      .select()
      .from(automations)
      .where(eq(automations.key, 'review_code'));
    return row;
  }
  async function resetSettings(
    values: Partial<typeof deploymentSettings.$inferInsert>,
  ) {
    await db
      .delete(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    await db
      .insert(deploymentSettings)
      .values({ id: 'default', setupCompletedAt: null, ...values });
  }

  type Row = Partial<typeof fastAgentParentEvents.$inferInsert>;
  const SETUP = { turnSource: 'platform_event', platformEventKind: 'setup' };
  const ANSWER = {
    turnSource: 'platform_event',
    platformEventKind: 'input_response',
  };
  async function addRow(event: Record<string, unknown>, row: Row = {}) {
    const eventKey = crypto.randomUUID();
    const [created] = await db
      .insert(fastAgentParentEvents)
      .values({
        conversationId,
        eventKey,
        parent: { sessionId: conversationId, conversation: identity },
        event: {
          type: 'human_follow_up',
          currentMessageId: eventKey,
          question: 'Continue.',
          ...event,
        },
        ...row,
      })
      .returning();
    return created!.id;
  }
  async function readRow(id: string) {
    const [row] = await db
      .select()
      .from(fastAgentParentEvents)
      .where(eq(fastAgentParentEvents.id, id));
    return row!;
  }
  async function addRetryNotice() {
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: 'turn:retry-notice-1',
      turnId: 'turn',
      turnSeq: 1,
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      ts: Date.now(),
      source: 'web',
      contentBlocks: [{ type: 'text', text: 'Retrying automatically…' }],
      // Setup turns keep their retry notices out of the transcript.
      metadata: {
        visibleInTranscript: false,
        purpose: 'progress',
        inferenceRetryActive: true,
      },
      payload: {},
    });
  }
  async function readRetryNotice() {
    const [notice] = await db
      .select()
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.conversationId, conversationId));
    return notice!;
  }
  async function setLease(respondingUntil: Date) {
    await db
      .update(sessions)
      .set({ respondingUntil })
      .where(eq(sessions.id, sessionId));
  }
  async function readLease() {
    const [session] = await db
      .select({ respondingUntil: sessions.respondingUntil })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return session!.respondingUntil;
  }
  const FALLBACK_MODEL = 'provider-b/model';
  const PARKED_RETRY: Row = {
    admission: 'inline',
    inferenceRetries: 1,
    retryAt: fromNow(60 * MINUTE_MS),
  };
  /** Puts the conversation on a fallback, as a turn that then parked did. */
  async function switchToFallback() {
    await db
      .update(fastAgentConversations)
      .set({ model: DEFAULT_TASK_MODEL_ID })
      .where(eq(fastAgentConversations.id, conversationId));
    const notice = {
      role: 'orchestration' as const,
      trigger: 'immediate' as const,
      fromProvider: 'provider-a',
      fromModelId: DEFAULT_TASK_MODEL_ID,
      errorSummary: 'The inference provider rejected these credentials.',
      toProvider: 'provider-b',
      toModelId: FALLBACK_MODEL,
      toReasoningEffort: null,
    };
    await switchFastAgentConversationModel({
      conversationId,
      expectedModel: DEFAULT_TASK_MODEL_ID,
      model: FALLBACK_MODEL,
      reasoningEffort: null,
      notice: {
        eventId: 'turn:model-fallback:1',
        turnId: 'turn',
        turnSeq: 1,
        ts: Date.now(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
        role: 'assistant',
        contentBlocks: [],
        metadata: { [MODEL_FALLBACK_NOTICE_PAYLOAD_KEY]: notice },
        payload: {},
        source: 'roomote',
      },
      fallbackState: {
        origin: { model: DEFAULT_TASK_MODEL_ID, reasoningEffort: null },
        parksConsumed: 0,
      },
    });
  }
  async function readModel() {
    const [conversation] = await db
      .select({ model: fastAgentConversations.model })
      .from(fastAgentConversations)
      .where(eq(fastAgentConversations.id, conversationId));
    return conversation!.model;
  }
  /** Runs what the command left for after the response. */
  async function runAfterCallbacks() {
    for (const [callback] of mocks.after.mock.calls) await callback();
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.requestStop.mockResolvedValue('stopped');
    [originalSettings] = await db
      .select()
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    originalReview = await readReview();
    await db.delete(automations).where(eq(automations.key, 'review_code'));

    const user = await userFactory.create({ role: 'admin' });
    auth = { userId: user.id, isAdmin: true } as UserAuthSuccess;
    identity = {
      surface: 'web',
      workspaceId: user.id,
      conversationId: crypto.randomUUID(),
    };
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({ userId: user.id, ...identity })
      .returning();
    conversationId = conversation!.id;
    sessionId = (await ensureSessionForFastConversation(db, conversationId)).id;
    await resetSettings({
      setupNewState: normalizeSetupNewState({
        setupSession: createSetupNewSetupSession({ sessionId }),
      }),
      metadata: { other_setting: { kept: true } },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .delete(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    if (originalSettings) {
      await db.insert(deploymentSettings).values(originalSettings);
    }
    await db.delete(automations).where(eq(automations.key, 'review_code'));
    if (originalReview) await db.insert(automations).values(originalReview);
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    await db
      .delete(fastAgentConversations)
      .where(eq(fastAgentConversations.id, conversationId));
    await db.delete(users).where(eq(users.id, auth.userId));
  });

  it('is limited to administrators', async () => {
    await expect(
      finishSetupCommand({ ...auth, isAdmin: false }),
    ).rejects.toThrow();

    expect((await readSettings()).setupCompletedAt).toBeNull();
  });

  it('completes with nothing else configured', async () => {
    await resetSettings({});

    await expect(finishSetupCommand(auth)).resolves.toEqual({
      success: true,
      completionState: 'completed',
    });

    expect((await readSettings()).setupCompletedAt).toBeInstanceOf(Date);
    expect(await getSetupModeChoice()).toEqual({
      mode: 'finished',
      chosenAt: expect.any(String),
      setupSessionId: null,
    });
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.enqueueTask).not.toHaveBeenCalled();
  });

  it('keeps the setup link and every other setting', async () => {
    const before = await readSettings();

    await finishSetupCommand(auth);

    const settings = await readSettings();
    expect(settings.setupNewState).toEqual(before.setupNewState);
    expect(settings.metadata).toMatchObject({
      other_setting: { kept: true },
      setup_mode: { mode: 'finished', setupSessionId: sessionId },
    });
  });

  it('does nothing when setup is already complete', async () => {
    const completedAt = new Date('2026-01-01T00:00:00.000Z');
    await db
      .update(deploymentSettings)
      .set({ setupCompletedAt: completedAt })
      .where(eq(deploymentSettings.id, 'default'));
    const row = await addRow(SETUP);

    await expect(finishSetupCommand(auth)).resolves.toEqual({
      success: true,
      completionState: 'already_completed',
    });

    expect((await readSettings()).setupCompletedAt).toEqual(completedAt);
    expect(await getSetupModeChoice()).toBeNull();
    expect((await readRow(row)).discardedAt).toBeNull();
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it('keeps the first completion when it is repeated', async () => {
    await finishSetupCommand(auth);
    const first = await readSettings();

    await finishSetupCommand(auth);

    const second = await readSettings();
    expect(second.setupCompletedAt).toEqual(first.setupCompletedAt);
    expect(second.metadata).toEqual(first.metadata);
    expect(mocks.captureEvent).toHaveBeenCalledOnce();
  });

  it('leaves automatic reviews as they are, unlike normal completion', async () => {
    await finishSetupCommand(auth);
    expect(await readReview()).toBeUndefined();

    await db
      .insert(automations)
      .values({ key: 'review_code', enabled: false, settings: { kept: true } });
    await resetSettings({});
    await finishSetupCommand(auth);
    expect(await readReview()).toMatchObject({
      enabled: false,
      settings: { kept: true },
    });

    await resetSettings({});
    await completeSetupCommand(auth);
    expect(await readReview()).toMatchObject({ enabled: true });
    expect(await getSetupModeChoice()).toBeNull();
  });

  it('discards waiting setup turns and answers, and keeps the rest', async () => {
    const userActionAt = fromNow(-MINUTE_MS).toISOString();
    const inline = { admission: 'inline' as const };
    const closed = await Promise.all([
      addRow(SETUP, { ...inline, retryAt: fromNow(MINUTE_MS) }),
      addRow(
        { ...SETUP, userActionAt },
        { ...inline, attempts: 1, retryAt: fromNow(MINUTE_MS) },
      ),
      addRow(
        { ...ANSWER, userActionAt },
        { ...inline, retryAt: fromNow(MINUTE_MS) },
      ),
      // Queued for the worker, and an owner that was interrupted.
      addRow(SETUP),
      addRow(SETUP, { ...inline, claimedUntil: fromNow(-MINUTE_MS) }),
    ]);
    const kept = await Promise.all([
      addRow({}, { retryAt: fromNow(MINUTE_MS) }),
      addRow({ type: 'task_settled' }),
    ]);

    await finishSetupCommand(auth);

    for (const id of closed) {
      expect(await readRow(id)).toMatchObject({
        deliveredAt: null,
        discardedAt: expect.any(Date),
        lastError: 'Setup left guided mode.',
      });
    }
    for (const id of kept) {
      expect((await readRow(id)).discardedAt).toBeNull();
    }
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('ends the turns of a setup session another administrator owns', async () => {
    const row = await addRow(SETUP);
    const other = await userFactory.create({ role: 'admin' });

    await finishSetupCommand({ ...auth, userId: other.id });

    expect((await readRow(row)).discardedAt).toBeInstanceOf(Date);
    await db.delete(users).where(eq(users.id, other.id));
  });

  it('closes the retry notice of a discarded turn without showing it', async () => {
    await addRow(SETUP, {
      admission: 'inline',
      retryAt: fromNow(MINUTE_MS),
    });
    await addRetryNotice();

    await finishSetupCommand(auth);

    expect(await readRetryNotice()).toMatchObject({
      contentBlocks: [],
      metadata: {
        visibleInTranscript: false,
        purpose: 'closeout',
        inferenceRetryActive: false,
      },
    });
  });

  it('ends the responding state of a discarded turn', async () => {
    await addRow(SETUP, PARKED_RETRY);
    await setLease(fromNow(10 * MINUTE_MS));

    await finishSetupCommand(auth);

    expect(await readLease()).toBeNull();
  });

  it('keeps the responding state while another turn may be running', async () => {
    const parked = await addRow(SETUP, PARKED_RETRY);
    await addRow({ type: 'task_settled' }, { attempts: 1 });
    const lease = fromNow(10 * MINUTE_MS);
    await setLease(lease);

    await finishSetupCommand(auth);

    expect((await readRow(parked)).discardedAt).toBeInstanceOf(Date);
    expect(await readLease()).toEqual(lease);
  });

  it.each([
    ['manual', chooseManualSetupCommand],
    ['finished', finishSetupCommand],
  ] as const)('leaves guided setup as %s', async (mode, leave) => {
    const chosenAt = fromNow(-60 * MINUTE_MS).toISOString();
    await setSetupModeChoice({
      mode: 'guided',
      chosenAt,
      setupSessionId: sessionId,
    });
    const row = await addRow(SETUP);

    await leave(auth);

    const choice = await getSetupModeChoice();
    expect(choice).toMatchObject({ mode, setupSessionId: sessionId });
    expect(Date.parse(choice!.chosenAt)).toBeGreaterThan(Date.parse(chosenAt));
    expect((await readRow(row)).discardedAt).toBeInstanceOf(Date);
  });

  it('also ends answers given during manual setup when it finishes', async () => {
    const chosenAt = fromNow(-60 * MINUTE_MS).toISOString();
    await setSetupModeChoice({
      mode: 'manual',
      chosenAt,
      setupSessionId: sessionId,
    });
    const answer = await addRow({
      ...ANSWER,
      userActionAt: fromNow(-MINUTE_MS).toISOString(),
    });

    await finishSetupCommand(auth);

    const choice = await getSetupModeChoice();
    expect(choice?.mode).toBe('finished');
    expect(Date.parse(choice!.chosenAt)).toBeGreaterThan(Date.parse(chosenAt));
    expect((await readRow(answer)).discardedAt).toBeInstanceOf(Date);
  });

  it.each<[string, Row]>([
    [
      'a claimed setup turn',
      { admission: 'inline', claimedUntil: fromNow(10 * MINUTE_MS) },
    ],
    ['a turn the worker delivers without a claim', { attempts: 1 }],
  ])('stops %s once, after the response', async (_name, row) => {
    const id = await addRow(SETUP, row);
    await addRow({}, { retryAt: fromNow(MINUTE_MS) });

    await finishSetupCommand(auth);
    expect(mocks.requestStop).not.toHaveBeenCalled();
    await runAfterCallbacks();

    expect(mocks.requestStop).toHaveBeenCalledOnce();
    expect(mocks.requestStop).toHaveBeenCalledWith(identity);
    expect((await readRow(id)).discardedAt).toBeNull();
  });

  it.each<[string, Record<string, unknown>, Row]>([
    ['a task result the worker delivers', { type: 'task_settled' }, {}],
    ['a typed reply', {}, { claimedUntil: fromNow(10 * MINUTE_MS) }],
  ])('does not stop while %s may be running', async (_name, event, row) => {
    await addRow(SETUP, { attempts: 1, retryAt: fromNow(-MINUTE_MS) });
    await addRow(event, { attempts: 1, ...row });

    await finishSetupCommand(auth);
    await runAfterCallbacks();

    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.requestStop).not.toHaveBeenCalled();
  });

  it('does not stop a setup turn that took in a typed reply', async () => {
    const setup = await addRow(SETUP, {
      admission: 'inline',
      claimedUntil: fromNow(10 * MINUTE_MS),
    });
    const reply = await addRow({});

    await finishSetupCommand(auth);
    // The running turn takes the reply in before the response is sent.
    await db
      .update(fastAgentParentEvents)
      .set({ deliveredAt: new Date() })
      .where(eq(fastAgentParentEvents.id, reply));
    await runAfterCallbacks();

    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.requestStop).not.toHaveBeenCalled();
    expect((await readRow(setup)).discardedAt).toBeNull();
  });

  it('stops a setup turn that cannot have taken in a typed reply', async () => {
    await addRow(SETUP, {
      admission: 'inline',
      claimedUntil: fromNow(10 * MINUTE_MS),
    });
    await Promise.all([
      // Settled before the setup turn existed.
      addRow({}, { deliveredAt: fromNow(-MINUTE_MS) }),
      // Turns of their own, and an answer that setup asked for.
      addRow({}, { admission: 'inline', deliveredAt: fromNow(0) }),
      addRow({ type: 'task_settled' }, { deliveredAt: fromNow(0) }),
      addRow(
        { ...ANSWER, userActionAt: fromNow(-MINUTE_MS).toISOString() },
        { deliveredAt: fromNow(0) },
      ),
    ]);

    await finishSetupCommand(auth);
    await runAfterCallbacks();

    expect(mocks.requestStop).toHaveBeenCalledOnce();
  });

  it('does not stop when the setup turn settled in the meantime', async () => {
    const row = await addRow(SETUP, { attempts: 1 });

    await finishSetupCommand(auth);
    await db
      .update(fastAgentParentEvents)
      .set({ deliveredAt: new Date() })
      .where(eq(fastAgentParentEvents.id, row));
    await runAfterCallbacks();

    expect(mocks.requestStop).not.toHaveBeenCalled();
  });

  it('discards a running setup turn that parked itself in the meantime', async () => {
    const row = await addRow(SETUP, { attempts: 1 });

    await finishSetupCommand(auth);
    await db
      .update(fastAgentParentEvents)
      .set({ retryAt: fromNow(MINUTE_MS) })
      .where(eq(fastAgentParentEvents.id, row));
    await runAfterCallbacks();

    expect((await readRow(row)).discardedAt).toBeInstanceOf(Date);
    expect(mocks.requestStop).not.toHaveBeenCalled();
  });

  it('does not stop when guided setup was chosen again in the meantime', async () => {
    await addRow(SETUP, { attempts: 1 });

    await finishSetupCommand(auth);
    await setSetupModeChoice({
      mode: 'guided',
      chosenAt: new Date().toISOString(),
      setupSessionId: sessionId,
    });
    await runAfterCallbacks();

    expect(mocks.requestStop).not.toHaveBeenCalled();
  });

  it('succeeds when ending the setup turns fails', async () => {
    await addRow(SETUP, { attempts: 1 });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.after.mockImplementationOnce(() => {
      throw new Error('no request scope');
    });

    await expect(finishSetupCommand(auth)).resolves.toMatchObject({
      completionState: 'completed',
    });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to end outstanding setup turns'),
    );

    // The same holds for a failing stop after the response.
    await resetSettings({
      setupNewState: normalizeSetupNewState({
        setupSession: createSetupNewSetupSession({ sessionId }),
      }),
    });
    mocks.after.mockClear();
    mocks.requestStop.mockRejectedValue(new Error('redis unavailable'));
    await finishSetupCommand(auth);
    await expect(runAfterCallbacks()).resolves.toBeUndefined();
    expect(mocks.requestStop).toHaveBeenCalledOnce();
  });

  describe('chooseManualSetupCommand', () => {
    it('is limited to administrators', async () => {
      await expect(
        chooseManualSetupCommand({ ...auth, isAdmin: false }),
      ).rejects.toThrow('Unauthorized');

      expect(await getSetupModeChoice()).toBeNull();
    });

    it('stores the choice and keeps the setup link', async () => {
      const before = await readSettings();

      await expect(chooseManualSetupCommand(auth)).resolves.toEqual({
        success: true,
      });

      const settings = await readSettings();
      expect(settings.setupCompletedAt).toBeNull();
      expect(settings.setupNewState).toEqual(before.setupNewState);
      expect(settings.metadata).toMatchObject({
        other_setting: { kept: true },
        setup_mode: {
          mode: 'manual',
          chosenAt: expect.any(String),
          setupSessionId: sessionId,
        },
      });
      expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it('works before there is a setup session', async () => {
      await resetSettings({});

      await chooseManualSetupCommand(auth);

      expect(await getSetupModeChoice()).toEqual({
        mode: 'manual',
        chosenAt: expect.any(String),
        setupSessionId: null,
      });
    });

    it('keeps the time of an earlier manual choice', async () => {
      const choice = {
        mode: 'manual' as const,
        chosenAt: '2026-01-01T00:00:00.000Z',
        setupSessionId: sessionId,
      };
      await setSetupModeChoice(choice);

      await chooseManualSetupCommand(auth);

      expect(await getSetupModeChoice()).toEqual(choice);
    });

    it('rejects a completed deployment', async () => {
      await resetSettings({ setupCompletedAt: new Date() });
      const row = await addRow(SETUP);

      await expect(chooseManualSetupCommand(auth)).rejects.toThrow(
        'Setup is already complete.',
      );

      expect(await getSetupModeChoice()).toBeNull();
      expect((await readRow(row)).discardedAt).toBeNull();
    });

    it('discards waiting setup turns and stops the running one', async () => {
      const waiting = await addRow(SETUP, { retryAt: fromNow(MINUTE_MS) });
      const typed = await addRow({}, { retryAt: fromNow(MINUTE_MS) });
      await addRow(SETUP, { attempts: 1 });

      await chooseManualSetupCommand(auth);
      await runAfterCallbacks();

      expect((await readRow(waiting)).lastError).toBe(
        'Setup left guided mode.',
      );
      expect((await readRow(typed)).discardedAt).toBeNull();
      expect(mocks.requestStop).toHaveBeenCalledExactlyOnceWith(identity);
    });
  });

  describe('continueGuidedSetupCommand', () => {
    const turnIds = () =>
      mocks.schedule.mock.calls.map(([turn]) => turn.currentMessageId);

    it('is limited to the administrator who owns the setup session', async () => {
      await expect(
        continueGuidedSetupCommand({ ...auth, isAdmin: false }),
      ).rejects.toThrow('Unauthorized');
      const row = await addRow(SETUP);
      await expect(
        continueGuidedSetupCommand({ ...auth, userId: crypto.randomUUID() }),
      ).rejects.toThrow('Only the setup session owner');

      expect((await readRow(row)).discardedAt).toBeNull();
      expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it('is only available during guided setup', async () => {
      await chooseManualSetupCommand(auth);
      await expect(continueGuidedSetupCommand(auth)).rejects.toThrow(
        'Guided setup is not in progress.',
      );

      await resetSettings({});
      await expect(continueGuidedSetupCommand(auth)).rejects.toThrow(
        'Guided setup is not in progress.',
      );

      await resetSettings({ setupCompletedAt: new Date() });
      await expect(continueGuidedSetupCommand(auth)).rejects.toThrow(
        'Setup is already complete.',
      );
      expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it('starts a new turn even when setup has not changed', async () => {
      await reconcileSetupPlatformEvents(auth);

      await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
        status: 'started',
      });

      // The turn for the unchanged state has settled and can never run again.
      await reconcileSetupPlatformEvents(auth);
      const [settled, continued, repeated] = turnIds();
      expect(repeated).toBe(settled);
      expect(continued).not.toBe(settled);
    });

    it('continues after a failed setup turn', async () => {
      await db.insert(fastAgentMessages).values({
        conversationId,
        eventId: 'failed-turn',
        turnId: 'failed-turn',
        turnSeq: 1,
        eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
        role: 'assistant',
        ts: Date.now(),
        source: 'web',
        metadata: { purpose: 'closeout', setupTurnFailed: true },
        payload: {},
      });

      await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
        status: 'started',
      });

      expect(mocks.schedule).toHaveBeenCalledOnce();
    });

    it('reports completion when nothing was left to do', async () => {
      vi.spyOn(
        await import('./setup-session-completion'),
        'completeConversationalSetupIfReady',
      ).mockResolvedValueOnce(true);

      await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
        status: 'completed',
      });
    });

    it('replaces waiting setup turns and keeps the rest', async () => {
      const replaced = await Promise.all([
        addRow(SETUP, { attempts: 1, retryAt: fromNow(60 * MINUTE_MS) }),
        addRow(SETUP, {
          admission: 'inline',
          claimedUntil: fromNow(-MINUTE_MS),
        }),
      ]);
      const parked = { retryAt: fromNow(MINUTE_MS) };
      const kept = await Promise.all([
        addRow({}, parked),
        addRow(ANSWER, parked),
        addRow({ type: 'task_settled' }, parked),
      ]);
      await addRetryNotice();

      await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
        status: 'started',
      });

      for (const id of replaced) {
        expect(await readRow(id)).toMatchObject({
          discardedAt: expect.any(Date),
          lastError: 'Replaced when setup was continued.',
        });
      }
      for (const id of kept) {
        expect((await readRow(id)).discardedAt).toBeNull();
      }
      expect(await readRetryNotice()).toMatchObject({
        contentBlocks: [],
        metadata: { visibleInTranscript: false, inferenceRetryActive: false },
      });
      expect(mocks.schedule).toHaveBeenCalledOnce();
    });

    it.each<[string, () => Promise<unknown>]>([
      ['at once', async () => {}],
      [
        'after manual setup',
        async () => {
          await chooseManualSetupCommand(auth);
          expect(await readModel()).toBe(DEFAULT_TASK_MODEL_ID);
          await setSetupModeChoice({
            mode: 'guided',
            chosenAt: new Date().toISOString(),
            setupSessionId: sessionId,
          });
        },
      ],
    ])(
      'undoes the model switch of a parked turn when continued %s',
      async (_name, before) => {
        await switchToFallback();
        await addRow(SETUP, PARKED_RETRY);
        await before();
        let modelAtStart: Promise<string | null> | undefined;
        mocks.schedule.mockImplementationOnce(() => {
          modelAtStart = readModel();
        });

        await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
          status: 'started',
        });

        expect(await readModel()).toBe(DEFAULT_TASK_MODEL_ID);
        expect(await modelAtStart).toBe(DEFAULT_TASK_MODEL_ID);
      },
    );

    it.each<[string, Row, () => Promise<unknown>]>([
      [
        'someone chose',
        PARKED_RETRY,
        async () => {
          await switchToFallback();
          await saveFastAgentModelSelection({
            conversationId,
            changes: { model: FALLBACK_MODEL },
            manualChoice: true,
          });
        },
      ],
      [
        'no fallback selected',
        PARKED_RETRY,
        () =>
          db
            .update(fastAgentConversations)
            .set({ model: FALLBACK_MODEL })
            .where(eq(fastAgentConversations.id, conversationId)),
      ],
      ['the replaced turn did not wait on', {}, switchToFallback],
    ])('keeps a model that %s', async (_name, row, prepare) => {
      await prepare();
      await addRow(SETUP, row);

      await continueGuidedSetupCommand(auth);

      expect(await readModel()).toBe(FALLBACK_MODEL);
      expect(mocks.schedule).toHaveBeenCalledOnce();
    });

    it.each<[string, Record<string, unknown>, Row]>([
      [
        'a claimed setup turn',
        SETUP,
        { admission: 'inline', claimedUntil: fromNow(10 * MINUTE_MS) },
      ],
      ['a setup turn the worker delivers', SETUP, { attempts: 1 }],
      ['a typed reply', {}, { attempts: 1 }],
    ])('does not start another turn beside %s', async (_name, event, row) => {
      await addRow(event, row);
      const waiting = await addRow(SETUP, { retryAt: fromNow(MINUTE_MS) });

      await expect(continueGuidedSetupCommand(auth)).resolves.toEqual({
        status: 'already_running',
      });

      expect((await readRow(waiting)).discardedAt).toBeNull();
      expect(mocks.schedule).not.toHaveBeenCalled();
    });
  });
});
