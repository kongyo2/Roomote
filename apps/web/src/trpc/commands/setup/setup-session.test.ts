const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  acquireTurnLock: vi.fn(),
  answerQuestion: vi.fn(),
  getStatus: vi.fn(),
  launchTask: vi.fn(),
  schedule: vi.fn(),
  submit: vi.fn(),
  complete: vi.fn(),
  enqueueTask: vi.fn(),
  startRecommendations: vi.fn(),
}));
vi.mock('../setup-new', () => ({
  getSetupNewStatusCommand: mocks.getStatus,
  startSetupRecommendationsCommand: mocks.startRecommendations,
}));
vi.mock('../fast-sessions', () => ({
  scheduleWebFastAgentTurn: mocks.schedule,
  submitFastSessionUserInputCommand: mocks.submit,
}));
vi.mock('./setup-session-completion', () => ({
  completeConversationalSetupIfReady: mocks.complete,
}));
vi.mock('@/lib/server/setup-funnel-telemetry', () => ({
  recordSetupFunnelMilestones: vi.fn(),
}));
vi.mock('@roomote/sdk/server', () => ({
  buildFastAgentArtifactCreator: vi.fn(),
  LINEAR_ORG_CONNECTION_ROLE: 'organization',
  admitFastAgentInlineHumanTurn: vi.fn().mockResolvedValue(null),
  resolveUserMcpServerConfigs: vi.fn().mockResolvedValue([]),
  wakeFastAgentParentEventsOnTurnRelease: vi.fn(),
}));
vi.mock('@roomote/cloud-agents/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/cloud-agents/server')>()),
  acquireFastAgentTurnLock: mocks.acquireTurnLock,
  answerFastAgentQuestion: mocks.answerQuestion,
  createFastAgentWebTaskLauncher: vi.fn(() => mocks.launchTask),
  enqueueTask: mocks.enqueueTask,
}));
vi.mock('@roomote/telemetry/server', () => ({ captureEvent: vi.fn() }));
vi.mock('next/server', () => ({ after: mocks.after }));

import {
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
  sql,
  userFactory,
  users,
} from '@roomote/db/server';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  createSetupNewSetupSession,
  normalizeSetupNewState,
  type AcpRequestUserInputPayload,
  type AutomationRecommendationBatch,
  type FastAgentCapabilityId,
  type SetupMode,
} from '@roomote/types';
import type { UserAuthSuccess } from '@/types';
import { SETUP_STARTER_TASKS } from '@/lib/setup-starter-tasks';
import { registerExclusiveAutomationSettingsDatabaseLock } from '@/testing/exclusive-automation-settings-database-lock';
import {
  getOrCreateSetupSessionCommand,
  getSetupSessionStatusCommand,
  notifySetupSourceControlSynchronized,
  reconcileSetupPlatformEvents,
  resolveSetupSessionTurnContext,
  scheduleSetupPlatformEvent,
  skipSetupSourceControlCommand,
  submitSetupSessionUserInputCommand,
} from './setup-session';
import { startManualStarterTasksCommand } from './manual-starter-tasks';
import {
  chooseManualSetupCommand,
  continueGuidedSetupCommand,
} from './setup-mode';

registerExclusiveAutomationSettingsDatabaseLock();

describe('optional setup integration discovery', () => {
  let auth: UserAuthSuccess;
  let sessionId: string;
  let conversationId: string;
  let ts: number;
  let actualFastSessions: typeof import('../fast-sessions');

  beforeAll(async () => {
    actualFastSessions = await vi.importActual('../fast-sessions');
  });

  async function readState() {
    const [row] = await db
      .select()
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    return normalizeSetupNewState(row?.setupNewState);
  }
  async function context() {
    return (await resolveSetupSessionTurnContext(auth, sessionId))!;
  }
  async function request(payload: AcpRequestUserInputPayload) {
    const row = {
      eventId: `event:${payload.requestId}`,
      turnId: payload.turnId,
      payload,
    };
    await db.insert(fastAgentMessages).values({
      ...row,
      payload: { ...payload },
      conversationId,
      turnSeq: 0,
      eventType: ACP_ENVELOPE_EVENT_TYPES.RequestUserInput,
      role: 'assistant',
      ts: ts++,
      source: 'web',
    });
    return row;
  }
  async function answeredCategory(
    category: string,
    values: string[],
    resolution: 'submitted' | 'cancelled' = 'submitted',
  ) {
    const payload: AcpRequestUserInputPayload = {
      requestId: `category:${category}`,
      sessionId: conversationId,
      turnId: `turn:${category}`,
      callId: category,
      status: 'pending',
      questions: [
        {
          id: `setup-tools-${category}`,
          header: category,
          question: 'Your tools?',
          isOther: true,
          isSecret: false,
        },
      ],
    };
    await request(payload);
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: `response:${category}`,
      turnId: payload.turnId,
      turnSeq: 1,
      eventType: ACP_ENVELOPE_EVENT_TYPES.RequestUserInputResponse,
      role: 'user',
      ts: ts++,
      source: 'web',
      payload: {
        requestId: payload.requestId,
        sessionId: conversationId,
        turnId: payload.turnId,
        callId: category,
        answers: { [`setup-tools-${category}`]: { answers: values } },
        resolution,
      },
    });
  }
  async function continueDiscovery(answer = 'continue') {
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_integrations');
    const row = await request({
      requestId: 'integrations',
      sessionId: conversationId,
      turnId: 'integrations',
      callId: 'integrations',
      status: 'pending',
      preset: 'setup_integrations',
      questions,
    });
    mocks.submit.mockImplementation(async (_auth, input, options) => {
      await options.persistSetupPresetResponse({
        fastConversationId: conversationId,
        request: row,
        answers: input.answers,
      });
      return { success: true };
    });
    return submitSetupSessionUserInputCommand(auth, {
      sessionId,
      requestId: 'integrations',
      answers: { 'setup-integrations': { answers: [answer] } },
    });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.acquireTurnLock.mockResolvedValue(
      Object.assign(vi.fn().mockResolvedValue(undefined), {
        signal: new AbortController().signal,
      }),
    );
    mocks.launchTask.mockResolvedValue({ taskId: 'starter-task' });
    mocks.enqueueTask.mockResolvedValue({ taskId: 'starter-task' });
    mocks.answerQuestion.mockImplementation(async ({ question, adapter }) => {
      const payload = JSON.parse(
        question.replace(/<\/?capability_offer_response>/g, ''),
      );
      for (const task of payload.selectedStarterTasks ?? []) {
        await adapter.launchTask({ prompt: task.prompt });
      }
    });
    ts = Date.now();
    const user = await userFactory.create({ role: 'admin' });
    auth = { userId: user.id, isAdmin: true } as UserAuthSuccess;
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        surface: 'web',
        userId: user.id,
        workspaceId: user.id,
        conversationId: `setup-test:${user.id}`,
      })
      .returning();
    conversationId = conversation!.id;
    const session = await ensureSessionForFastConversation(db, conversationId);
    sessionId = session.id;
    const state = normalizeSetupNewState({
      setupSession: createSetupNewSetupSession({ sessionId }),
    });
    await db
      .insert(deploymentSettings)
      .values({ id: 'default', setupCompletedAt: null, setupNewState: state })
      .onConflictDoUpdate({
        target: deploymentSettings.id,
        set: { setupCompletedAt: null, setupNewState: state },
      });
    mocks.getStatus.mockImplementation(async () => ({
      setupNewState: await readState(),
      setupCompletedAt: null,
      modelSetup: { setupSatisfied: true },
      computeSetup: { setupSatisfied: true, providers: [] },
      sourceControlSetup: {
        setupSatisfied: true,
        providers: [
          {
            provider: 'github',
            label: 'GitHub',
            connected: true,
            repositoryCount: 1,
          },
        ],
      },
    }));
    mocks.complete.mockResolvedValue(true);
  });
  afterEach(async () => {
    await db
      .update(deploymentSettings)
      .set({
        setupNewState: normalizeSetupNewState({}),
        metadata: sql`${deploymentSettings.metadata} - 'setup_mode'`,
      })
      .where(eq(deploymentSettings.id, 'default'));
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    await db
      .delete(fastAgentConversations)
      .where(eq(fastAgentConversations.id, conversationId));
    await db.delete(users).where(eq(users.id, auth.userId));
  });

  it('offers the compact recommended integrations without a discovery questionnaire', async () => {
    mocks.getStatus.mockImplementation(async () => ({
      setupNewState: await readState(),
      setupCompletedAt: null,
      modelSetup: { setupSatisfied: true },
      computeSetup: { setupSatisfied: false, providers: [] },
      sourceControlSetup: { setupSatisfied: false, providers: [] },
    }));
    await skipSetupSourceControlCommand(auth, sessionId);
    mocks.schedule.mockClear();
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_integrations');
    expect(questions).toHaveLength(1);
    expect(questions[0]?.options?.map((option) => option.id)).toEqual([
      'notion',
      'sentry',
      'linear',
      'jira',
      'vercel',
      'continue',
    ]);
    expect(mocks.schedule).not.toHaveBeenCalled();
    expect(
      (await readState()).setupSession?.integrationDiscoveryCompletedAt,
    ).toBeNull();
  });

  it('validates capability arguments and allows source control after an initial skip', async () => {
    await expect(
      (await context()).adapterExtensions!.offerCapability!({
        capability: 'integrations',
        message: 'Connect Slack.',
        integrationIds: ['slack'],
      }),
    ).rejects.toThrow('An offered integration was not found.');

    const state = await readState();
    state.setupSession!.sourceControlSkippedAt = '2026-01-01T00:00:00.000Z';
    await db
      .update(deploymentSettings)
      .set({ setupCompletedAt: new Date(), setupNewState: state })
      .where(eq(deploymentSettings.id, 'default'));
    mocks.getStatus.mockImplementation(async () => ({
      setupNewState: await readState(),
      setupCompletedAt: new Date(),
      modelSetup: { setupSatisfied: true },
      computeSetup: { setupSatisfied: true, providers: [] },
      sourceControlSetup: {
        setupSatisfied: false,
        providers: [
          {
            provider: 'gitlab',
            label: 'GitLab',
            connected: false,
            repositoryCount: 0,
          },
        ],
      },
    }));

    const completedContext = await context();
    expect(
      JSON.parse(completedContext.setupSnapshot).initialMilestones
        .source_control,
    ).toBe('declined');
    await expect(
      completedContext.adapterExtensions!.offerCapability!({
        capability: 'source_control',
        message: 'Connect GitLab so I can retrieve the event from your code.',
        provider: 'gitlab',
      }),
    ).resolves.toMatchObject({
      capability: 'source_control',
      provider: 'gitlab',
    });
  });

  it('persists an immutable response and advances only the first setup resolution', async () => {
    const offerId = 'cap:integration-offer';
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: 'integration-offer',
      turnId: 'integration-offer-turn',
      turnSeq: 1,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
      role: 'assistant',
      contentBlocks: [{ type: 'text', text: 'Connect useful tools.' }],
      metadata: { visibleInTranscript: true },
      payload: {
        offerId,
        capability: 'integrations',
        message: 'Connect useful tools.',
        integrationIds: ['notion'],
        status: 'pending',
      },
      source: 'web',
    });
    await actualFastSessions.resolveFastSessionCapabilityOfferCommand(auth, {
      sessionId,
      offerId,
      capability: 'integrations',
      resolution: 'dismissed',
    });
    await actualFastSessions.resolveFastSessionCapabilityOfferCommand(auth, {
      sessionId,
      offerId,
      capability: 'integrations',
      resolution: 'dismissed',
    });

    const responses = await db
      .select({ payload: fastAgentMessages.payload })
      .from(fastAgentMessages)
      .where(
        eq(
          fastAgentMessages.eventType,
          ACP_ENVELOPE_EVENT_TYPES.CapabilityOfferResponse,
        ),
      );
    expect(responses).toHaveLength(1);
    expect(responses[0]?.payload).toMatchObject({
      offerId,
      capability: 'integrations',
      resolution: 'dismissed',
    });
    expect(
      (await readState()).setupSession?.integrationDiscoveryCompletedAt,
    ).toEqual(expect.any(String));
  });

  it('reconciles completion after source control and integrations are both skipped', async () => {
    mocks.getStatus.mockImplementation(async () => ({
      setupNewState: await readState(),
      setupCompletedAt: null,
      modelSetup: { setupSatisfied: true },
      computeSetup: { setupSatisfied: false, providers: [] },
      sourceControlSetup: { setupSatisfied: false, providers: [] },
    }));
    await skipSetupSourceControlCommand(auth, sessionId);
    mocks.complete.mockClear();

    const offerId = 'cap:integration-skip';
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: 'integration-skip-offer',
      turnId: 'integration-skip-turn',
      turnSeq: 1,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
      role: 'assistant',
      contentBlocks: [{ type: 'text', text: 'Connect useful tools.' }],
      metadata: { visibleInTranscript: true },
      payload: {
        offerId,
        capability: 'integrations',
        message: 'Connect useful tools.',
        integrationIds: ['notion'],
        status: 'pending',
      },
      source: 'web',
    });

    await actualFastSessions.resolveFastSessionCapabilityOfferCommand(auth, {
      sessionId,
      offerId,
      capability: 'integrations',
      resolution: 'dismissed',
    });

    const setupSession = (await readState()).setupSession;
    expect(setupSession).toMatchObject({
      sourceControlSkippedAt: expect.any(String),
      integrationDiscoveryCompletedAt: expect.any(String),
    });
    expect(mocks.complete).toHaveBeenCalledWith(
      auth,
      expect.objectContaining({
        setupNewState: expect.objectContaining({
          setupSession: expect.objectContaining({
            sourceControlSkippedAt: expect.any(String),
            integrationDiscoveryCompletedAt: expect.any(String),
          }),
        }),
      }),
      [],
    );
  });

  it('launches each selected starter task once when the sandbox is ready', async () => {
    const state = await readState();
    state.setupSession!.integrationDiscoveryCompletedAt =
      '2026-01-01T00:00:00.000Z';
    await db
      .update(deploymentSettings)
      .set({ setupNewState: state })
      .where(eq(deploymentSettings.id, 'default'));
    const offerId = 'cap:starter-work';
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: 'starter-work-offer',
      turnId: 'starter-work-offer-turn',
      turnSeq: 1,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
      role: 'assistant',
      contentBlocks: [{ type: 'text', text: 'Choose starter work.' }],
      metadata: { visibleInTranscript: true },
      payload: {
        offerId,
        capability: 'starter_work',
        message: 'Choose starter work.',
        status: 'pending',
      },
      source: 'web',
    });
    await actualFastSessions.resolveFastSessionCapabilityOfferCommand(auth, {
      sessionId,
      offerId,
      capability: 'starter_work',
      resolution: 'completed',
      selectedIds: ['speed-up-ci', 'security-scan'],
    });

    const setupTurn = mocks.schedule.mock.calls.find(([turn]) =>
      turn.question.includes('starter_selection'),
    )?.[0];
    expect(setupTurn).toBeDefined();
    const starterSelection = JSON.parse(
      setupTurn!.question.replace(/<\/?platform_event>/g, ''),
    ).changes.find(
      (change: { type: string }) => change.type === 'starter_selection',
    );
    for (const task of starterSelection.starterTasks) {
      await setupTurn!.delivery.adapter.launchTask({ prompt: task.prompt });
    }
    await mocks.after.mock.calls[0]![0]();

    expect(mocks.launchTask).toHaveBeenCalledTimes(2);
    expect(mocks.launchTask.mock.calls.map(([input]) => input.prompt)).toEqual(
      SETUP_STARTER_TASKS.slice(0, 2).map((task) => task.prompt),
    );
  });

  it('persists source decline, renders its receipt, wakes continuation, and suppresses repository offers', async () => {
    mocks.getStatus.mockImplementation(async () => ({
      setupNewState: await readState(),
      setupCompletedAt: null,
      modelSetup: { setupSatisfied: true },
      computeSetup: { setupSatisfied: false, providers: [] },
      sourceControlSetup: { setupSatisfied: false, providers: [] },
    }));

    await expect(
      skipSetupSourceControlCommand(auth, sessionId),
    ).resolves.toEqual({ success: true });

    expect((await readState()).setupSession?.sourceControlSkippedAt).toEqual(
      expect.any(String),
    );
    const messages = await db
      .select({ payload: fastAgentMessages.payload })
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.conversationId, conversationId));
    expect(
      messages.find(
        ({ payload }) =>
          (payload as { setupReceipt?: { kind?: string } } | null)?.setupReceipt
            ?.kind === 'source_skipped',
      )?.payload,
    ).toMatchObject({
      setupReceipt: {
        presentation: {
          label: 'Skipped source control',
          iconKey: 'git-branch',
        },
      },
    });
    const event = JSON.parse(
      mocks.schedule.mock.calls[0]![0].question.replace(
        /<\/?platform_event>/g,
        '',
      ),
    );
    expect(event.snapshot.sourceControl.skipped).toBe(true);
    expect(
      event.changes.map((change: { type: string }) => change.type),
    ).toEqual(['session_creation', 'source_skipped']);
  });

  it('treats synchronized repositories as superseding an earlier source decline', async () => {
    await skipSetupSourceControlCommand(auth, sessionId);
    mocks.schedule.mockClear();

    await reconcileSetupPlatformEvents(auth);

    const event = JSON.parse(
      mocks.schedule.mock.calls[0]![0].question.replace(
        /<\/?platform_event>/g,
        '',
      ),
    );
    expect(event.snapshot.sourceControl).toMatchObject({
      repositoryCount: 1,
      skipped: false,
    });
    expect(
      event.changes.map((change: { type: string }) => change.type),
    ).toEqual(['session_creation', 'source_connection']);
  });

  it('persists cancellation as an early skip and completes an empty final match server-side', async () => {
    await answeredCategory('communication', [], 'cancelled');
    const snapshot = JSON.parse(
      (await context()).setupSnapshot,
    ).integrationDiscovery;
    expect(snapshot).toMatchObject({
      skipped: true,
      completed: false,
      matchedIntegrationIds: [],
    });
    await reconcileSetupPlatformEvents(auth);
    expect(mocks.schedule).toHaveBeenCalledOnce();
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_integrations');
    expect(questions).toEqual([]);
    expect(
      JSON.parse((await context()).setupSnapshot).integrationDiscovery
        .completed,
    ).toBe(true);
  });

  it('keeps canonical prose-derived connector matches on the persisted final request across reloads', async () => {
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_integrations', {
      documents: { answers: ['Granola', 'Google Docs'] },
      'project-tracking': { answers: ['Vercel'] },
    });
    expect(questions[0]?.options?.map((option) => option.id)).toEqual([
      'vercel',
      'granola',
      'continue',
    ]);
    await request({
      requestId: 'prose-tools',
      sessionId: conversationId,
      turnId: 'prose-tools',
      callId: 'prose-tools',
      status: 'pending',
      preset: 'setup_integrations',
      questions,
    });
    const [saved] = await db
      .select()
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.eventId, 'event:prose-tools'));
    expect(saved?.payload).toMatchObject({
      preset: 'setup_integrations',
      questions: [
        {
          options: [
            { id: 'vercel', label: 'Vercel' },
            { id: 'granola', label: 'Granola' },
            { id: 'continue', label: 'Continue' },
          ],
        },
      ],
    });
    expect(
      JSON.parse((await context()).setupSnapshot).integrationDiscovery,
    ).toMatchObject({
      completed: false,
      matchedIntegrationIds: ['vercel', 'granola'],
    });
  });

  it('accepts the legacy continuation label for an existing setup card', async () => {
    await answeredCategory('documents', ['Notion']);
    await expect(continueDiscovery('Continue')).resolves.toEqual({
      success: true,
    });
    expect(
      (await readState()).setupSession?.integrationDiscoveryCompletedAt,
    ).toEqual(expect.any(String));
    const [response] = await db
      .select({ metadata: fastAgentMessages.metadata })
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.eventId, 'event:integrations:response'));
    expect(response?.metadata).toMatchObject({ userId: auth.userId });
    const messages = await db
      .select({ payload: fastAgentMessages.payload })
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.conversationId, conversationId));
    expect(
      messages.find(
        ({ payload }) =>
          (
            payload as {
              setupReceipt?: { kind?: string };
            } | null
          )?.setupReceipt?.kind === 'integration_discovery',
      )?.payload,
    ).toMatchObject({
      setupReceipt: {
        presentation: {
          label: 'Asked about integrations',
          iconKey: 'plug',
        },
      },
    });
  });

  it('silently closes a replayed integration preset after the offer is resolved', async () => {
    await continueDiscovery();

    await expect(
      (await context()).adapterExtensions!.resolveUserInputPreset!(
        'setup_integrations',
      ),
    ).resolves.toEqual([]);
  });

  it('rejects setup replies from a collaborator instead of dropping setup guards', async () => {
    const collaborator = await userFactory.create({ role: 'admin' });
    const collaboratorAuth = {
      userId: collaborator.id,
      isAdmin: true,
    } as UserAuthSuccess;
    try {
      await expect(
        resolveSetupSessionTurnContext(collaboratorAuth, sessionId),
      ).rejects.toThrow('Only the setup session owner can reply during setup.');
    } finally {
      await db.delete(users).where(eq(users.id, collaborator.id));
    }
  });

  it('keeps capability context available after setup completes', async () => {
    const collaborator = await userFactory.create({ role: 'admin' });
    const collaboratorAuth = {
      userId: collaborator.id,
      isAdmin: true,
    } as UserAuthSuccess;
    await db
      .update(deploymentSettings)
      .set({ setupCompletedAt: new Date() })
      .where(eq(deploymentSettings.id, 'default'));
    try {
      const resolved = await resolveSetupSessionTurnContext(
        collaboratorAuth,
        sessionId,
      );
      expect(resolved).toMatchObject({
        setupSession: false,
        adapterExtensions: { offerCapability: expect.any(Function) },
      });
      expect(resolved!.adapterExtensions!.assertTaskLaunch).toBeUndefined();
      expect(
        resolved!.adapterExtensions!.resolveUserInputPreset,
      ).toBeUndefined();
      expect(JSON.parse(resolved!.setupSnapshot)).toMatchObject({
        recommendedNextCapability: null,
        capabilities: { starter_work: { canOffer: false } },
      });
    } finally {
      await db.delete(users).where(eq(users.id, collaborator.id));
    }
  });

  it.each([
    ['while first work is pending', null],
    ['after setup completes', new Date('2026-01-01T00:00:00.000Z')],
  ])(
    'keeps integration offers but removes setup-only behavior from ordinary admin Sessions %s',
    async (_label, setupCompletedAt) => {
      const [ordinaryConversation] = await db
        .insert(fastAgentConversations)
        .values({
          surface: 'web',
          userId: auth.userId,
          workspaceId: auth.userId,
          conversationId: `ordinary-session:${crypto.randomUUID()}`,
        })
        .returning();
      const ordinarySession = await ensureSessionForFastConversation(
        db,
        ordinaryConversation!.id,
      );
      await db
        .update(deploymentSettings)
        .set({ setupCompletedAt })
        .where(eq(deploymentSettings.id, 'default'));
      mocks.getStatus.mockImplementation(async () => ({
        setupNewState: await readState(),
        setupCompletedAt,
        modelSetup: { setupSatisfied: true },
        computeSetup: { setupSatisfied: true, providers: [] },
        sourceControlSetup: {
          setupSatisfied: true,
          providers: [
            {
              provider: 'github',
              label: 'GitHub',
              connected: true,
              repositoryCount: 1,
            },
          ],
        },
      }));

      try {
        const resolved = await resolveSetupSessionTurnContext(
          auth,
          ordinarySession.id,
        );
        expect(resolved).toMatchObject({
          setupSession: false,
          adapterExtensions: { offerCapability: expect.any(Function) },
        });
        expect(resolved!.adapterExtensions!.assertTaskLaunch).toBeUndefined();
        expect(
          resolved!.adapterExtensions!.resolveUserInputPreset,
        ).toBeUndefined();
        expect(JSON.parse(resolved!.setupSnapshot)).toMatchObject({
          recommendedNextCapability: null,
          capabilities: {
            integrations: { canOffer: true },
            starter_work: { canOffer: false },
          },
        });
      } finally {
        await db.delete(sessions).where(eq(sessions.id, ordinarySession.id));
        await db
          .delete(fastAgentConversations)
          .where(eq(fastAgentConversations.id, ordinaryConversation!.id));
      }
    },
  );

  it('does not advance onboarding from an integration card in an ordinary Session', async () => {
    const [ordinaryConversation] = await db
      .insert(fastAgentConversations)
      .values({
        surface: 'web',
        userId: auth.userId,
        workspaceId: auth.userId,
        conversationId: `ordinary-offer:${crypto.randomUUID()}`,
      })
      .returning();
    const ordinarySession = await ensureSessionForFastConversation(
      db,
      ordinaryConversation!.id,
    );
    const offerId = 'cap:ordinary-integration-offer';
    await db.insert(fastAgentMessages).values({
      conversationId: ordinaryConversation!.id,
      eventId: 'ordinary-integration-offer',
      turnId: 'ordinary-integration-offer-turn',
      turnSeq: 1,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
      role: 'assistant',
      contentBlocks: [{ type: 'text', text: 'Connect Notion.' }],
      metadata: { visibleInTranscript: true },
      payload: {
        offerId,
        capability: 'integrations',
        message: 'Connect Notion.',
        integrationIds: ['notion'],
        status: 'pending',
      },
      source: 'web',
    });
    mocks.schedule.mockClear();

    try {
      await actualFastSessions.resolveFastSessionCapabilityOfferCommand(auth, {
        sessionId: ordinarySession.id,
        offerId,
        capability: 'integrations',
        resolution: 'completed',
      });

      const state = await readState();
      expect(state.setupSession?.integrationDiscoveryCompletedAt).toBeNull();
      expect(state.setupSession?.starterTaskSelection).toBeNull();
      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).toHaveBeenCalledOnce();
      await mocks.after.mock.calls[0]![0]();
      const turn = mocks.answerQuestion.mock.calls.at(-1)?.[0];
      expect(JSON.parse(turn.setupSnapshot)).toMatchObject({
        recommendedNextCapability: null,
        capabilities: { starter_work: { canOffer: false } },
      });
      expect(turn.adapter.offerCapability).toEqual(expect.any(Function));
      expect(turn.adapter.assertTaskLaunch).toBeUndefined();
    } finally {
      await db.delete(sessions).where(eq(sessions.id, ordinarySession.id));
      await db
        .delete(fastAgentConversations)
        .where(eq(fastAgentConversations.id, ordinaryConversation!.id));
    }
  });

  it('retains first-work launch gating in the active setup Session', async () => {
    const adapter = (await context()).adapterExtensions!;
    await expect(adapter.assertTaskLaunch!()).rejects.toThrow(
      'Choose your first work before starting a task.',
    );

    const state = await readState();
    state.setupSession!.starterTaskSelection = {
      requestId: 'manual-work',
      taskIds: [],
      selectedAt: new Date().toISOString(),
    };
    await db
      .update(deploymentSettings)
      .set({ setupNewState: state })
      .where(eq(deploymentSettings.id, 'default'));

    await expect(
      (await context()).adapterExtensions!.assertTaskLaunch!(),
    ).resolves.toBeUndefined();
  });

  it('gives non-admin Sessions readiness without callable capability cards', async () => {
    const member = await userFactory.create({ role: 'member' });
    const [memberConversation] = await db
      .insert(fastAgentConversations)
      .values({
        surface: 'web',
        userId: member.id,
        workspaceId: member.id,
        conversationId: `member-session:${member.id}`,
      })
      .returning();
    const memberSession = await ensureSessionForFastConversation(
      db,
      memberConversation!.id,
    );
    // The real status command is admin-only; a member turn must never reach it.
    mocks.getStatus.mockRejectedValue(new Error('Unauthorized'));
    try {
      const resolved = await resolveSetupSessionTurnContext(
        { userId: member.id, isAdmin: false } as UserAuthSuccess,
        memberSession.id,
      );
      expect(mocks.getStatus).not.toHaveBeenCalled();
      expect(resolved?.adapterExtensions).toBeUndefined();
      expect(resolved?.setupSession).toBe(false);
      const snapshot = JSON.parse(resolved!.setupSnapshot);
      expect(snapshot.recommendedNextCapability).toBeNull();
      expect(snapshot.capabilities.integrations).toMatchObject({
        canOffer: false,
        unavailableReason: expect.stringContaining('administrator'),
      });
      expect(snapshot.capabilities.starter_work.canOffer).toBe(false);
    } finally {
      await db.delete(sessions).where(eq(sessions.id, memberSession.id));
      await db
        .delete(fastAgentConversations)
        .where(eq(fastAgentConversations.id, memberConversation!.id));
      await db.delete(users).where(eq(users.id, member.id));
    }
  });

  it('allows an admin collaborator to resolve a pending setup card after completion', async () => {
    const pendingRequest = await request({
      requestId: 'pending-after-completion',
      sessionId: conversationId,
      turnId: 'pending-after-completion',
      callId: 'pending-after-completion',
      status: 'pending',
      preset: 'setup_integrations',
      questions: [
        {
          id: 'setup-integrations',
          header: 'Your tools',
          question: 'Continue setup?',
          isOther: false,
          isSecret: false,
          options: [
            {
              id: 'continue',
              label: 'Continue',
              description: 'Continue without connections',
            },
          ],
        },
      ],
    });
    const collaborator = await userFactory.create({ role: 'admin' });
    const collaboratorAuth = {
      userId: collaborator.id,
      isAdmin: true,
    } as UserAuthSuccess;
    await db
      .update(deploymentSettings)
      .set({ setupCompletedAt: new Date() })
      .where(eq(deploymentSettings.id, 'default'));
    mocks.submit.mockImplementationOnce(async (_auth, input, options) => {
      await options.persistSetupPresetResponse({
        fastConversationId: conversationId,
        request: pendingRequest,
        answers: input.answers,
      });
      return { success: true };
    });
    try {
      await expect(
        submitSetupSessionUserInputCommand(collaboratorAuth, {
          sessionId,
          requestId: 'pending-after-completion',
          answers: { 'setup-integrations': { answers: ['continue'] } },
        }),
      ).resolves.toEqual({ success: true });
      expect(mocks.submit).toHaveBeenCalledWith(
        collaboratorAuth,
        expect.objectContaining({ requestId: 'pending-after-completion' }),
        expect.objectContaining({ setupSession: true }),
      );
      expect(mocks.schedule).toHaveBeenCalled();
    } finally {
      await db.delete(users).where(eq(users.id, collaborator.id));
    }
  });

  it('resumes persisted category answers and exactly matches catalog options in homepage order', async () => {
    await answeredCategory('communication', ['Discord', 'slack']);
    await answeredCategory('monitoring', ['Grafana', 'Sentry', 'Datadog']);
    const turn = await context();
    const snapshot = JSON.parse(turn.setupSnapshot).integrationDiscovery;
    expect(snapshot.answeredCategoryIds).toEqual(['monitoring']);
    expect(snapshot.unsupportedTools).toEqual(['Datadog']);
    expect(
      snapshot.categories.map((category: { id: string }) => category.id),
    ).toEqual(['documents', 'monitoring', 'project-tracking']);
    const questions = await turn.adapterExtensions!.resolveUserInputPreset!(
      'setup_integrations',
      {
        communication: { answers: ['Teams'] },
        documents: { answers: ['notion'] },
        'project-tracking': { answers: ['Jira-like'] },
      },
    );
    expect(questions[0]?.options?.map((option) => option.id)).toEqual([
      'notion',
      'sentry',
      'grafana',
      'continue',
    ]);
    await continueDiscovery();
    expect(
      JSON.parse((await context()).setupSnapshot).integrationDiscovery
        .matchedIntegrationIds,
    ).toEqual(['sentry', 'grafana']);
  });

  it('filters provider IDs out of old persisted preset options and new hints', async () => {
    await request({
      requestId: 'legacy-integrations',
      sessionId: conversationId,
      turnId: 'legacy',
      callId: 'legacy',
      status: 'pending',
      preset: 'setup_integrations',
      questions: [
        {
          id: 'setup-integrations',
          header: 'Tools',
          question: 'Your tools?',
          isOther: false,
          isSecret: false,
          options: [
            { id: 'slack', label: 'Slack', description: 'Old provider option' },
            {
              id: 'vercel',
              label: 'Vercel',
              description: 'Old provider option',
            },
            {
              id: 'supabase',
              label: 'Supabase',
              description: 'Eligible connector',
            },
          ],
        },
      ],
    });
    const turn = await context();
    expect(
      JSON.parse(turn.setupSnapshot).integrationDiscovery.matchedIntegrationIds,
    ).toEqual(['vercel', 'supabase']);
    const questions = await turn.adapterExtensions!.resolveUserInputPreset!(
      'setup_integrations',
      {
        documents: { answers: ['Slack', 'Vercel', 'Railway'] },
        communication: { answers: ['discord'] },
      },
    );
    expect(questions[0]?.options?.map(({ id }) => id)).toEqual([
      'vercel',
      'supabase',
      'railway',
      'continue',
    ]);
  });

  it('coalesces setup changes into one deterministic turn without discovery-first dropping', async () => {
    expect(await reconcileSetupPlatformEvents(auth)).toBe(true);
    expect(mocks.complete).toHaveBeenCalled();
    expect(
      mocks.schedule.mock.calls.map(
        ([turn]) =>
          JSON.parse(turn.question.replace(/<\/?platform_event>/g, '')).type,
      ),
    ).toEqual(['setup_state_changed']);
    expect(
      JSON.parse(
        mocks.schedule.mock.calls[0]![0].question.replace(
          /<\/?platform_event>/g,
          '',
        ),
      ).changes.map((change: { type: string }) => change.type),
    ).toEqual(['session_creation', 'source_connection']);
    await answeredCategory('documents', ['Notion']);
    mocks.schedule.mockClear();
    await reconcileSetupPlatformEvents(auth);
    for (const kind of [
      'provider_selection',
      'source_connection',
      'compute_readiness',
      'starter_selection',
      'recommendation_readiness',
    ] as const) {
      expect(
        await scheduleSetupPlatformEvent(auth, {
          kind,
          fingerprint: 'test',
          payload: {},
        }),
      ).toEqual({ scheduled: true });
    }
    expect(mocks.schedule).toHaveBeenCalledTimes(6);
    const starterQuestions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_starter_tasks');
    expect(starterQuestions).toHaveLength(1);
    await continueDiscovery();
    expect(
      mocks.schedule.mock.calls.some(([turn]) =>
        turn.question.includes('starter_request'),
      ),
    ).toBe(true);
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_starter_tasks');
    expect(questions[0]?.options).toEqual(
      SETUP_STARTER_TASKS.map((task) => ({
        id: task.id,
        label: task.title,
        description: task.description,
      })),
    );
  });

  async function unlink() {
    await db
      .update(deploymentSettings)
      .set({ setupNewState: normalizeSetupNewState({}) })
      .where(eq(deploymentSettings.id, 'default'));
  }

  async function offer(
    capability: FastAgentCapabilityId,
    offeredAt: number,
    target = { sessionId, conversationId },
  ) {
    const offerId = `cap:${capability}`;
    await db.insert(fastAgentMessages).values({
      conversationId: target.conversationId,
      eventId: `offer:${capability}`,
      turnId: `offer-turn:${capability}`,
      turnSeq: 1,
      ts: offeredAt,
      eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
      role: 'assistant',
      payload: {
        offerId,
        capability,
        message: 'Set this up.',
        ...(capability === 'integrations'
          ? { integrationIds: ['notion'] }
          : {}),
        status: 'pending',
      },
      source: 'web',
    });
    return (
      resolution: 'completed' | 'dismissed',
      actor = auth,
      selectedIds?: string[],
    ) =>
      actualFastSessions.resolveFastSessionCapabilityOfferCommand(actor, {
        sessionId: target.sessionId,
        offerId,
        capability,
        resolution,
        ...(selectedIds ? { selectedIds } : {}),
      });
  }

  describe('checking setup status', () => {
    const PAST = '2026-01-01T00:00:00.000Z';

    async function updateSetupState(
      update: (state: Awaited<ReturnType<typeof readState>>) => void,
    ) {
      const state = await readState();
      update(state);
      await db
        .update(deploymentSettings)
        .set({ setupNewState: state })
        .where(eq(deploymentSettings.id, 'default'));
    }
    async function selectStarterWork() {
      await updateSetupState((state) => {
        state.setupSession!.integrationDiscoveryCompletedAt = PAST;
        state.setupSession!.starterTaskSelection = {
          requestId: 'starter-request',
          taskIds: ['speed-up-ci'],
          selectedAt: PAST,
        };
      });
    }
    async function finishScoring() {
      await updateSetupState((state) => {
        state.automationRecommendations = {
          status: 'ready',
          inputFingerprint: 'scored',
          applicationState: 'pending',
          recommendations: [],
        } as unknown as AutomationRecommendationBatch;
      });
    }
    function setSandboxReady(setupSatisfied: boolean) {
      const ready = mocks.getStatus.getMockImplementation()!;
      mocks.getStatus.mockImplementation(async () => ({
        ...(await ready()),
        computeSetup: { setupSatisfied, providers: [] },
      }));
    }
    async function readRows() {
      const messages = await db
        .select()
        .from(fastAgentMessages)
        .where(eq(fastAgentMessages.conversationId, conversationId))
        .orderBy(fastAgentMessages.id);
      const events = await db
        .select()
        .from(fastAgentParentEvents)
        .where(eq(fastAgentParentEvents.conversationId, conversationId))
        .orderBy(fastAgentParentEvents.id);
      const settings = await db
        .select()
        .from(deploymentSettings)
        .where(eq(deploymentSettings.id, 'default'));
      return { messages, events, settings };
    }
    function scheduledChanges(): string[][] {
      return mocks.schedule.mock.calls.map(([turn]) =>
        JSON.parse(
          turn.question.replace(/<\/?platform_event>/g, ''),
        ).changes.map((change: { type: string }) => change.type),
      );
    }

    it.each([
      { name: 'fresh', prepare: async () => {} },
      { name: 'changed', prepare: selectStarterWork },
      {
        name: 'failed',
        prepare: () =>
          insertAssistantCloseout('failed', { setupTurnFailed: true }),
      },
      {
        name: 'abandoned',
        prepare: async () => {
          await reconcileSetupPlatformEvents(auth);
          await db.insert(fastAgentParentEvents).values({
            conversationId,
            eventKey: `abandoned:${conversationId}`,
            parent: {
              sessionId: conversationId,
              conversation: {
                surface: 'web',
                workspaceId: auth.userId,
                conversationId: `setup-test:${auth.userId}`,
              },
            },
            event: {
              type: 'human_follow_up',
              currentMessageId:
                mocks.schedule.mock.calls[0]![0].currentMessageId,
            },
            admission: 'inline',
            discardedAt: new Date(),
            lastError: 'Gave up after 5 attempts.',
          });
          mocks.schedule.mockClear();
        },
      },
    ])('starts and records nothing for a $name setup', async ({ prepare }) => {
      mocks.complete.mockResolvedValue(false);
      await prepare();
      const before = await readRows();

      await expect(getSetupSessionStatusCommand(auth)).resolves.toMatchObject({
        ready: true,
        sessionId,
        mode: 'guided',
        completed: false,
        rail: { inference: 'ready', source: 'ready' },
      });

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).not.toHaveBeenCalled();
      expect(await readRows()).toEqual(before);
    });

    it('only reports manual setup', async () => {
      await setSetupModeChoice({
        mode: 'manual',
        chosenAt: PAST,
        setupSessionId: sessionId,
      });
      const before = await readRows();

      await expect(getSetupSessionStatusCommand(auth)).resolves.toMatchObject({
        ready: false,
        sessionId: null,
        mode: 'manual',
        completed: false,
      });

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.complete).not.toHaveBeenCalled();
      expect(await readRows()).toEqual(before);
    });

    it('returns to the choice once the setup session is deleted', async () => {
      await setSetupModeChoice({
        mode: 'guided',
        chosenAt: PAST,
        setupSessionId: sessionId,
      });
      await db.delete(sessions).where(eq(sessions.id, sessionId));
      const before = await readRows();

      await expect(getSetupSessionStatusCommand(auth)).resolves.toMatchObject({
        ready: false,
        sessionId: null,
        mode: 'choice',
        completed: false,
      });

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.complete).not.toHaveBeenCalled();
      expect(await readRows()).toEqual(before);
    });

    it('reports completed setup without another completion', async () => {
      const incomplete = mocks.getStatus.getMockImplementation()!;
      mocks.getStatus.mockImplementation(async () => ({
        ...(await incomplete()),
        setupCompletedAt: new Date(),
      }));

      await expect(getSetupSessionStatusCommand(auth)).resolves.toMatchObject({
        ready: false,
        sessionId: null,
        mode: 'completed',
        completed: true,
      });

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.complete).not.toHaveBeenCalled();
    });

    it('completes setup after the queue launched the starter work', async () => {
      await selectStarterWork();
      await db.insert(fastAgentMessages).values({
        conversationId,
        eventId: 'queued-launch',
        turnId: 'queued-launch',
        turnSeq: 0,
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolCall,
        role: 'tool',
        ts: ts++,
        source: 'web',
        payload: {
          toolCallId: 'queued-launch',
          toolName: 'launch_task',
          status: 'in_progress',
          rawInput: { arguments: { prompt: SETUP_STARTER_TASKS[0]!.prompt } },
        },
      });

      await expect(getSetupSessionStatusCommand(auth)).resolves.toMatchObject({
        mode: 'completed',
        completed: true,
      });

      expect(mocks.complete).toHaveBeenCalledExactlyOnceWith(
        auth,
        expect.anything(),
        ['speed-up-ci'],
      );
      expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it("leads another administrator to the owner's session", async () => {
      await expect(
        getSetupSessionStatusCommand({ ...auth, userId: 'other-admin' }),
      ).resolves.toMatchObject({
        ready: false,
        sessionId,
        mode: 'guided',
        completed: false,
      });
      expect(mocks.complete).not.toHaveBeenCalled();
    });

    it('launches starter work once when the sandbox card completes', async () => {
      await selectStarterWork();
      const resolve = await offer('sandbox', ts++);

      await resolve('completed');

      expect(scheduledChanges()).toEqual([
        expect.arrayContaining(['starter_selection']),
      ]);
      expect(mocks.after).toHaveBeenCalledOnce();

      // A page that is opened again still shows the card and completes it.
      await resolve('completed');
      expect(mocks.schedule).toHaveBeenCalledOnce();
      expect(mocks.after).toHaveBeenCalledOnce();
    });

    it("leaves a sandbox card that another administrator's page completes to the owner", async () => {
      await selectStarterWork();
      const resolve = await offer('sandbox', ts++);
      const other = await userFactory.create({ role: 'admin' });
      try {
        const before = await readRows();

        await expect(
          resolve('completed', { ...auth, userId: other.id }),
        ).resolves.toEqual({ success: true });

        await expect(readRows()).resolves.toEqual(before);
        expect(mocks.schedule).not.toHaveBeenCalled();
        expect(mocks.after).not.toHaveBeenCalled();

        await resolve('completed');

        expect(scheduledChanges()).toEqual([
          expect.arrayContaining(['starter_selection']),
        ]);
        expect(mocks.after).toHaveBeenCalledOnce();
      } finally {
        await db.delete(users).where(eq(users.id, other.id));
      }
    });

    it('still answers a sandbox card when setup cannot be continued', async () => {
      await selectStarterWork();
      const resolve = await offer('sandbox', ts++);
      mocks.getStatus.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(resolve('completed')).resolves.toEqual({ success: true });

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).toHaveBeenCalledOnce();

      await continueGuidedSetupCommand(auth);
      expect(scheduledChanges()).toEqual([
        expect.arrayContaining(['starter_selection']),
      ]);
    });

    it('only answers a sandbox card once setup is complete', async () => {
      await selectStarterWork();
      const resolve = await offer('sandbox', ts++);
      await db
        .update(deploymentSettings)
        .set({ setupCompletedAt: new Date() })
        .where(eq(deploymentSettings.id, 'default'));

      await resolve('completed');

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).toHaveBeenCalledOnce();
    });

    it('only answers a sandbox card in an ordinary session', async () => {
      await selectStarterWork();
      const [ordinary] = await db
        .insert(fastAgentConversations)
        .values({
          surface: 'web',
          userId: auth.userId,
          workspaceId: auth.userId,
          conversationId: `ordinary-sandbox:${crypto.randomUUID()}`,
        })
        .returning();
      const ordinarySession = await ensureSessionForFastConversation(
        db,
        ordinary!.id,
      );
      try {
        const resolve = await offer('sandbox', ts++, {
          sessionId: ordinarySession.id,
          conversationId: ordinary!.id,
        });

        await resolve('completed');

        expect(mocks.schedule).not.toHaveBeenCalled();
        expect(mocks.after).toHaveBeenCalledOnce();
      } finally {
        await db.delete(sessions).where(eq(sessions.id, ordinarySession.id));
        await db
          .delete(fastAgentConversations)
          .where(eq(fastAgentConversations.id, ordinary!.id));
      }
    });

    it('offers automation suggestions that were scored late with the next setup action', async () => {
      setSandboxReady(false);
      mocks.complete.mockResolvedValue(false);
      await selectStarterWork();
      const resolve = await offer('sandbox', ts++);
      await finishScoring();

      await getSetupSessionStatusCommand(auth);
      expect(mocks.schedule).not.toHaveBeenCalled();

      await continueGuidedSetupCommand(auth);
      expect(scheduledChanges()).toEqual([
        expect.arrayContaining(['recommendation_readiness']),
      ]);

      mocks.schedule.mockClear();
      setSandboxReady(true);
      await resolve('completed');
      expect(scheduledChanges()).toEqual([
        expect.arrayContaining([
          'starter_selection',
          'recommendation_readiness',
        ]),
      ]);
    });
  });

  it('schedules one corrective milestone turn after an applicable offer is missed', async () => {
    await reconcileSetupPlatformEvents(auth);
    const initialTurn = mocks.schedule.mock.calls[0]![0];

    await initialTurn.adapterExtensions.onTurnSettled();

    expect(mocks.schedule).toHaveBeenCalledTimes(2);
    expect(mocks.schedule.mock.calls[1]![0].question).toContain(
      'capability_milestone_correction',
    );
    expect(mocks.schedule.mock.calls[1]![0].question).toContain('integrations');
  });

  async function insertAssistantCloseout(
    eventId: string,
    metadata: Record<string, unknown>,
  ) {
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId,
      turnId: eventId,
      turnSeq: 0,
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      ts: ts++,
      source: 'web',
      metadata: { visibleInTranscript: true, purpose: 'closeout', ...metadata },
      payload: {},
    });
  }

  it('waits for the user after a failed setup turn instead of correcting it', async () => {
    await reconcileSetupPlatformEvents(auth);
    const { onTurnSettled } =
      mocks.schedule.mock.calls[0]![0].adapterExtensions;
    await insertAssistantCloseout('failed', { setupTurnFailed: true });
    await insertAssistantCloseout('hidden', { visibleInTranscript: false });

    await onTurnSettled();
    expect(mocks.schedule).toHaveBeenCalledTimes(1);

    await insertAssistantCloseout('recovered', {});
    await onTurnSettled();
    expect(mocks.schedule).toHaveBeenCalledTimes(2);
  });

  it('does not correct a milestone while a turn is still pending', async () => {
    await reconcileSetupPlatformEvents(auth);
    const { onTurnSettled } =
      mocks.schedule.mock.calls[0]![0].adapterExtensions;
    const [pending] = await db
      .insert(fastAgentParentEvents)
      .values({
        conversationId,
        eventKey: `pending:${conversationId}`,
        parent: {
          sessionId: conversationId,
          conversation: {
            surface: 'web',
            workspaceId: auth.userId,
            conversationId: `setup-test:${auth.userId}`,
          },
        },
        event: { type: 'human_follow_up' },
        admission: 'inline',
        retryAt: new Date(Date.now() + 60_000),
      })
      .returning();

    await onTurnSettled();
    expect(mocks.schedule).toHaveBeenCalledTimes(1);

    await db
      .update(fastAgentParentEvents)
      .set({ deliveredAt: new Date() })
      .where(eq(fastAgentParentEvents.id, pending!.id));
    await onTurnSettled();
    expect(mocks.schedule).toHaveBeenCalledTimes(2);
  });

  it('counts every selected launch call as attempted even when launches fail', async () => {
    const state = await readState();
    state.setupSession!.integrationDiscoveryCompletedAt =
      '2026-01-01T00:00:00.000Z';
    state.setupSession!.starterTaskSelection = {
      requestId: 'starter-request',
      taskIds: ['speed-up-ci', 'security-scan'],
      selectedAt: new Date(Date.now() - 1_000).toISOString(),
    };
    await db
      .update(deploymentSettings)
      .set({ setupNewState: state })
      .where(eq(deploymentSettings.id, 'default'));

    await db.insert(fastAgentMessages).values(
      SETUP_STARTER_TASKS.slice(0, 2).map((task, index) => ({
        conversationId,
        eventId: `launch:${index}`,
        turnId: 'starter-launches',
        turnSeq: index,
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolCall,
        role: 'tool' as const,
        ts: Date.now() + index,
        source: 'web' as const,
        payload: {
          toolCallId: `launch:${index}`,
          toolName: 'launch_task',
          status: 'in_progress',
          rawInput: { arguments: { prompt: task.prompt } },
        },
      })),
    );

    await reconcileSetupPlatformEvents(auth);

    expect(mocks.complete).toHaveBeenCalledWith(auth, expect.anything(), [
      'speed-up-ci',
      'security-scan',
    ]);
  });

  it('preserves a manual starter-task continuation across reconciliation', async () => {
    const questions = await (
      await context()
    ).adapterExtensions!.resolveUserInputPreset!('setup_starter_tasks');
    const pendingRequest = await request({
      requestId: 'manual-starter-request',
      sessionId: conversationId,
      turnId: 'manual-starter-request',
      callId: 'manual-starter-request',
      status: 'pending',
      preset: 'setup_starter_tasks',
      questions,
    });
    mocks.submit.mockImplementationOnce(async (_auth, input, options) => {
      await options.persistSetupPresetResponse({
        fastConversationId: conversationId,
        request: pendingRequest,
        answers: input.answers,
      });
      return { success: true };
    });

    await submitSetupSessionUserInputCommand(auth, {
      sessionId,
      requestId: 'manual-starter-request',
      answers: {},
    });

    expect((await readState()).setupSession?.starterTaskSelection).toEqual({
      requestId: 'manual-starter-request',
      taskIds: [],
      selectedAt: expect.any(String),
    });
    mocks.schedule.mockClear();
    await reconcileSetupPlatformEvents(auth);
    expect(
      mocks.schedule.mock.calls.some(([turn]) =>
        turn.question.includes('starter_request'),
      ),
    ).toBe(false);
  });

  it('preserves old sessions without retroactively starting optional discovery', async () => {
    const state = await readState();
    delete state.setupSession!.integrationDiscoveryCompletedAt;
    await db
      .update(deploymentSettings)
      .set({ setupNewState: state })
      .where(eq(deploymentSettings.id, 'default'));
    expect(
      JSON.parse((await context()).setupSnapshot).integrationDiscovery
        .completed,
    ).toBe(true);
    await expect(getOrCreateSetupSessionCommand(auth)).resolves.toEqual({
      sessionId,
      created: false,
    });
    expect(await getSetupModeChoice()).toBeNull();
    expect(
      mocks.schedule.mock.calls.some(([turn]) =>
        turn.question.includes('starter_request'),
      ),
    ).toBe(true);
  });

  it('restricts setup continuation and context to its admin owner', async () => {
    await expect(
      submitSetupSessionUserInputCommand(
        { ...auth, isAdmin: false },
        { sessionId, requestId: 'integrations', answers: {} },
      ),
    ).rejects.toThrow('Unauthorized');
    await expect(
      submitSetupSessionUserInputCommand(
        { ...auth, userId: 'other-admin' },
        { sessionId, requestId: 'integrations', answers: {} },
      ),
    ).rejects.toThrow('does not belong');
    await expect(
      resolveSetupSessionTurnContext(
        { ...auth, userId: 'other-admin' },
        sessionId,
      ),
    ).rejects.toThrow('Only the setup session owner can reply during setup.');
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  describe('after the administrator leaves guided setup', () => {
    const PAST = '2026-01-01T00:00:00.000Z';
    const FUTURE = '2999-01-01T00:00:00.000Z';

    async function choose(mode: SetupMode, chosenAt = PAST) {
      await setSetupModeChoice({ mode, chosenAt, setupSessionId: sessionId });
    }
    async function messageCount() {
      return (
        await db
          .select({ id: fastAgentMessages.id })
          .from(fastAgentMessages)
          .where(eq(fastAgentMessages.conversationId, conversationId))
      ).length;
    }
    function turnId(call = 0): string {
      return mocks.schedule.mock.calls[call]![0].currentMessageId;
    }
    it.each(['manual', 'finished'] as const)(
      'schedules nothing and records nothing by itself when %s',
      async (mode) => {
        await reconcileSetupPlatformEvents(auth);
        const guidedTurn = mocks.schedule.mock.calls[0]![0];
        await choose(mode);
        mocks.schedule.mockClear();
        mocks.complete.mockClear();
        const before = await messageCount();
        const state = await readState();
        await db
          .update(deploymentSettings)
          .set({
            setupNewState: {
              ...state,
              computeProvider: 'docker',
              sourceControlProvider: 'github',
            },
          })
          .where(eq(deploymentSettings.id, 'default'));

        await expect(reconcileSetupPlatformEvents(auth)).resolves.toBe(false);
        await notifySetupSourceControlSynchronized(auth);
        await guidedTurn.adapterExtensions.onIntegrationDiscoveryCompleted?.();
        await guidedTurn.adapterExtensions.onTurnSettled();
        await expect(
          scheduleSetupPlatformEvent(auth, {
            kind: 'source_connection',
            fingerprint: 'test',
            payload: {},
          }),
        ).resolves.toEqual({ scheduled: false });

        expect(mocks.schedule).not.toHaveBeenCalled();
        expect(mocks.complete).not.toHaveBeenCalled();
        expect(await messageCount()).toBe(before);
      },
    );

    it('does not complete setup when a starter task launches', async () => {
      const state = await readState();
      state.setupSession!.starterTaskSelection = {
        requestId: 'starter-request',
        taskIds: ['speed-up-ci'],
        selectedAt: PAST,
      };
      await db
        .update(deploymentSettings)
        .set({ setupNewState: state })
        .where(eq(deploymentSettings.id, 'default'));
      await reconcileSetupPlatformEvents(auth);
      const { launchTask } = mocks.schedule.mock.calls[0]![0].delivery.adapter;
      mocks.complete.mockClear();

      await launchTask({ prompt: 'Work' });
      expect(mocks.complete).toHaveBeenCalledOnce();

      await choose('manual');
      await launchTask({ prompt: 'Work' });
      expect(mocks.complete).toHaveBeenCalledOnce();
    });

    it('answers an existing integration card once without completing setup', async () => {
      await choose('manual');
      await continueDiscovery();

      expect(mocks.schedule).toHaveBeenCalledOnce();
      expect(mocks.schedule.mock.calls[0]![0]).toMatchObject({
        platformEventKind: 'setup',
        userActionAt: expect.any(String),
      });
      expect(mocks.complete).not.toHaveBeenCalled();
    });

    it('answers an existing starter card once', async () => {
      const questions = await (
        await context()
      ).adapterExtensions!.resolveUserInputPreset!('setup_starter_tasks');
      const row = await request({
        requestId: 'starter',
        sessionId: conversationId,
        turnId: 'starter',
        callId: 'starter',
        status: 'pending',
        preset: 'setup_starter_tasks',
        questions,
      });
      await choose('manual');
      mocks.submit.mockImplementationOnce(async (_auth, input, options) => {
        await options.persistSetupPresetResponse({
          fastConversationId: conversationId,
          request: row,
          answers: input.answers,
        });
        return { success: true };
      });

      await submitSetupSessionUserInputCommand(auth, {
        sessionId,
        requestId: 'starter',
        answers: { 'setup-starter-tasks': { answers: ['speed-up-ci'] } },
      });

      expect(mocks.schedule).toHaveBeenCalledOnce();
      expect(mocks.schedule.mock.calls[0]![0].userActionAt).toEqual(
        expect.any(String),
      );
    });

    it('does not replay an answer saved before leaving', async () => {
      await continueDiscovery();
      mocks.schedule.mockClear();
      const replay = () =>
        actualFastSessions.submitFastSessionUserInputCommand(auth, {
          sessionId,
          requestId: 'integrations',
          answers: { 'setup-integrations': { answers: ['continue'] } },
        });
      await choose('manual', new Date(Date.now() + 60_000).toISOString());
      await replay();
      expect(mocks.schedule).not.toHaveBeenCalled();

      await choose('manual');
      await replay();
      expect(mocks.schedule).toHaveBeenCalledOnce();
    });

    it('records a card that completes by itself without starting a turn', async () => {
      const resolve = await offer('sandbox', Date.parse(PAST) - 1);
      await choose('manual');

      await resolve('completed');

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).not.toHaveBeenCalled();
      const [response] = await db
        .select({ payload: fastAgentMessages.payload })
        .from(fastAgentMessages)
        .where(eq(fastAgentMessages.eventId, 'offer:sandbox:response'));
      expect(response?.payload).toMatchObject({ resolution: 'completed' });
    });

    it('answers a starter card from before leaving, because only a click completes it', async () => {
      const resolve = await offer('starter_work', Date.parse(PAST) - 1);
      await choose('manual');

      await resolve('completed', auth, ['speed-up-ci']);

      expect(mocks.schedule).toHaveBeenCalledOnce();
      const { userActionAt } = mocks.schedule.mock.calls[0]![0];
      expect(Date.parse(userActionAt)).toBeGreaterThan(Date.parse(PAST));
      expect(
        (await readState()).setupSession?.starterTaskSelection?.taskIds,
      ).toEqual(['speed-up-ci']);
    });

    it('still advances the recorded setup progress of such a card', async () => {
      const resolve = await offer('integrations', Date.parse(PAST) - 1);
      await choose('manual');

      await resolve('completed');

      expect(mocks.schedule).not.toHaveBeenCalled();
      expect(mocks.after).not.toHaveBeenCalled();
      expect(
        (await readState()).setupSession?.integrationDiscoveryCompletedAt,
      ).toEqual(expect.any(String));
    });

    it.each([
      { name: 'dismissed', offeredAt: -1, resolution: 'dismissed' as const },
      { name: 'offered later', offeredAt: 1, resolution: 'completed' as const },
    ])(
      'answers a sandbox card that was $name',
      async ({ offeredAt, resolution }) => {
        const resolve = await offer('sandbox', Date.parse(PAST) + offeredAt);
        await choose('manual');

        await resolve(resolution);

        // Only guided setup also moves on to its next step.
        expect(mocks.schedule).not.toHaveBeenCalled();
        expect(mocks.after).toHaveBeenCalledOnce();
        await mocks.after.mock.calls[0]![0]();
        expect(mocks.answerQuestion).toHaveBeenCalledOnce();
      },
    );

    it('keeps turn ids unless a run key asks for a fresh one', async () => {
      await reconcileSetupPlatformEvents(auth);
      await reconcileSetupPlatformEvents(auth);
      await reconcileSetupPlatformEvents(auth, { runKey: PAST });
      await reconcileSetupPlatformEvents(auth, { runKey: FUTURE });

      expect(turnId(1)).toBe(turnId(0));
      expect(new Set([turnId(0), turnId(2), turnId(3)]).size).toBe(3);
    });

    it('allows a separate correction for each guided choice', async () => {
      await reconcileSetupPlatformEvents(auth);
      const { onTurnSettled } =
        mocks.schedule.mock.calls[0]![0].adapterExtensions;
      mocks.schedule.mockClear();

      await onTurnSettled();
      await choose('guided', PAST);
      await onTurnSettled();
      await onTurnSettled();
      await choose('guided', FUTURE);
      await onTurnSettled();

      expect(turnId(2)).toBe(turnId(1));
      expect(new Set([turnId(0), turnId(1), turnId(3)]).size).toBe(3);
    });
  });

  describe('choosing guided setup', () => {
    async function removeSession(id: string) {
      const [session] = await db
        .delete(sessions)
        .where(eq(sessions.id, id))
        .returning({ fastConversationId: sessions.fastConversationId });
      await db
        .delete(fastAgentConversations)
        .where(eq(fastAgentConversations.id, session!.fastConversationId!));
    }

    it('returns from manual setup to the same session with one new turn', async () => {
      await getOrCreateSetupSessionCommand(auth);
      const earlierTurnId = mocks.schedule.mock.calls[0]![0].currentMessageId;
      await chooseManualSetupCommand(auth);
      const manual = await getSetupModeChoice();
      mocks.schedule.mockClear();

      await expect(getOrCreateSetupSessionCommand(auth)).resolves.toEqual({
        sessionId,
        created: false,
      });

      const guided = await getSetupModeChoice();
      expect(guided).toMatchObject({
        mode: 'guided',
        setupSessionId: sessionId,
      });
      expect(Date.parse(guided!.chosenAt)).toBeGreaterThanOrEqual(
        Date.parse(manual!.chosenAt),
      );
      expect(mocks.schedule).toHaveBeenCalledOnce();
      // The earlier turn may have been discarded, so its id cannot run again.
      expect(mocks.schedule.mock.calls[0]![0].currentMessageId).not.toBe(
        earlierTurnId,
      );

      // Opening guided setup once more is not another choice.
      await getOrCreateSetupSessionCommand(auth);
      expect(await getSetupModeChoice()).toEqual(guided);
      expect(mocks.schedule.mock.calls[1]![0].currentMessageId).toBe(
        mocks.schedule.mock.calls[0]![0].currentMessageId,
      );
    });

    it('repeats the turn of a return after setup changed in manual setup', async () => {
      await getOrCreateSetupSessionCommand(auth);
      await chooseManualSetupCommand(auth);
      await db
        .update(deploymentSettings)
        .set({
          setupNewState: { ...(await readState()), computeProvider: 'docker' },
        })
        .where(eq(deploymentSettings.id, 'default'));
      mocks.schedule.mockClear();

      await getOrCreateSetupSessionCommand(auth);
      await getOrCreateSetupSessionCommand(auth);

      const [first, second] = mocks.schedule.mock.calls.map(
        ([turn]) => turn.currentMessageId,
      );
      expect(second).toBe(first);
    });

    it('does not order starter tasks again that were started in manual setup', async () => {
      const state = await readState();
      state.setupSession!.starterTaskSelection = {
        requestId: 'starter-request',
        taskIds: ['speed-up-ci'],
        selectedAt: '2026-01-01T00:00:00.000Z',
      };
      await db
        .update(deploymentSettings)
        .set({ setupNewState: state })
        .where(eq(deploymentSettings.id, 'default'));
      await chooseManualSetupCommand(auth);
      await startManualStarterTasksCommand(auth, {
        requestId: crypto.randomUUID(),
        taskIds: ['speed-up-ci'],
      });
      expect(mocks.enqueueTask).toHaveBeenCalledOnce();

      await getOrCreateSetupSessionCommand(auth);

      expect(mocks.schedule).toHaveBeenCalledOnce();
      expect(mocks.schedule.mock.calls[0]![0].question).not.toContain(
        '"starter_selection"',
      );
    });

    it('corrects a missed card again after returning from manual setup', async () => {
      await reconcileSetupPlatformEvents(auth);
      const { onTurnSettled } =
        mocks.schedule.mock.calls[0]![0].adapterExtensions;
      await onTurnSettled();
      const discarded = mocks.schedule.mock.calls[1]![0].currentMessageId;
      await chooseManualSetupCommand(auth);
      await getOrCreateSetupSessionCommand(auth);
      const resumed = mocks.schedule.mock.calls[2]![0];
      mocks.schedule.mockClear();

      await resumed.adapterExtensions.onTurnSettled();

      expect(mocks.schedule).toHaveBeenCalledOnce();
      const correction = mocks.schedule.mock.calls[0]![0];
      expect(correction.question).toContain('capability_milestone_correction');
      expect(correction.currentMessageId).not.toBe(discarded);
    });

    it('records the choice with a new session and scores synchronized repositories', async () => {
      await unlink();
      mocks.startRecommendations.mockRejectedValueOnce(new Error('offline'));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await getOrCreateSetupSessionCommand(auth);

      error.mockRestore();
      expect(result).toEqual({ sessionId: expect.any(String), created: true });
      expect(result.sessionId).not.toBe(sessionId);
      const { setupSession } = await readState();
      expect(setupSession?.sessionId).toBe(result.sessionId);
      expect(await getSetupModeChoice()).toEqual({
        mode: 'guided',
        chosenAt: setupSession?.startedAt,
        setupSessionId: result.sessionId,
      });
      expect(mocks.startRecommendations).toHaveBeenCalledOnce();
      expect(mocks.schedule).toHaveBeenCalledOnce();
      await removeSession(result.sessionId);
    });

    it('creates a session after the retained one was deleted in manual setup', async () => {
      await chooseManualSetupCommand(auth);
      await removeSession(sessionId);
      expect((await getSetupModeChoice())?.mode).toBe('manual');

      const result = await getOrCreateSetupSessionCommand(auth);

      expect(result.created).toBe(true);
      expect(await getSetupModeChoice()).toMatchObject({
        mode: 'guided',
        setupSessionId: result.sessionId,
      });
      await removeSession(result.sessionId);
    });

    it.each(['no stored choice', 'guided'] as const)(
      'leads another administrator to a live guided session (%s)',
      async (stored) => {
        if (stored === 'guided') {
          await setSetupModeChoice({
            mode: 'guided',
            chosenAt: new Date().toISOString(),
            setupSessionId: sessionId,
          });
        }
        const choice = await getSetupModeChoice();
        const other = await userFactory.create({ role: 'admin' });

        await expect(
          getOrCreateSetupSessionCommand({ ...auth, userId: other.id }),
        ).resolves.toEqual({ sessionId, created: false });

        expect((await readState()).setupSession?.sessionId).toBe(sessionId);
        expect(await getSetupModeChoice()).toEqual(choice);
        expect(mocks.schedule).not.toHaveBeenCalled();
        await db.delete(users).where(eq(users.id, other.id));
      },
    );

    it('opens one session when guided setup is started twice at once', async () => {
      await unlink();

      const results = await Promise.all([
        getOrCreateSetupSessionCommand(auth),
        getOrCreateSetupSessionCommand(auth),
      ]);

      expect(results[0].sessionId).toBe(results[1].sessionId);
      expect(results.filter(({ created }) => created)).toHaveLength(1);
      await removeSession(results[0].sessionId);
    });

    it.each([
      { mode: 'guided', choose: () => getOrCreateSetupSessionCommand(auth) },
      { mode: 'manual', choose: () => chooseManualSetupCommand(auth) },
    ])(
      'stores no $mode choice while setup is being completed',
      async ({ choose }) => {
        let outcome!: Promise<unknown>;
        await db.transaction(async (tx) => {
          await tx
            .update(deploymentSettings)
            .set({ setupCompletedAt: new Date() })
            .where(eq(deploymentSettings.id, 'default'));
          outcome = choose().catch((error: unknown) => error);
          // Commit only once the choice waits for this transaction.
          await vi.waitFor(async () => {
            const waiting = await db.execute(
              sql`SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database()
                    AND pg_backend_pid() <> pid
                    AND wait_event = 'transactionid'`,
            );
            expect(waiting).not.toHaveLength(0);
          });
        });

        expect(await outcome).toEqual(new Error('Setup is already complete.'));
        expect(await getSetupModeChoice()).toBeNull();
      },
    );

    it.each(['no linked session', 'a deleted session'] as const)(
      'starts nothing when providers change with %s',
      async (kind) => {
        if (kind === 'no linked session') await unlink();
        else await db.delete(sessions).where(eq(sessions.id, sessionId));
        const readConversations = () =>
          db
            .select({
              id: fastAgentConversations.id,
              sessionId: sessions.id,
            })
            .from(fastAgentConversations)
            .leftJoin(
              sessions,
              eq(sessions.fastConversationId, fastAgentConversations.id),
            )
            .where(eq(fastAgentConversations.userId, auth.userId));
        const before = await readConversations();

        await reconcileSetupPlatformEvents(auth);
        await notifySetupSourceControlSynchronized(auth);
        await expect(
          scheduleSetupPlatformEvent(auth, {
            kind: 'source_connection',
            fingerprint: 'test',
            payload: {},
          }),
        ).resolves.toEqual({ scheduled: false });

        expect(mocks.schedule).not.toHaveBeenCalled();
        expect(await getSetupModeChoice()).toBeNull();
        expect(await readConversations()).toEqual(before);
        // Scoring a repository needs no model request.
        expect(mocks.startRecommendations).toHaveBeenCalledTimes(
          kind === 'no linked session' ? 0 : 1,
        );
      },
    );

    it('gives another administrator a session of their own after manual setup', async () => {
      await chooseManualSetupCommand(auth);
      const other = await userFactory.create({ role: 'admin' });

      const result = await getOrCreateSetupSessionCommand({
        ...auth,
        userId: other.id,
      });

      expect(result.created).toBe(true);
      expect(result.sessionId).not.toBe(sessionId);
      expect((await readState()).setupSession?.sessionId).toBe(
        result.sessionId,
      );
      await removeSession(result.sessionId);
      await db.delete(users).where(eq(users.id, other.id));
    });

    it('rejects a completed deployment', async () => {
      await db
        .update(deploymentSettings)
        .set({ setupCompletedAt: new Date() })
        .where(eq(deploymentSettings.id, 'default'));

      await expect(getOrCreateSetupSessionCommand(auth)).rejects.toThrow(
        'Setup is already complete.',
      );

      expect(await getSetupModeChoice()).toBeNull();
      expect(mocks.schedule).not.toHaveBeenCalled();
    });
  });
});
