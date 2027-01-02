import {
  db,
  deploymentSettings,
  ensureSessionForFastConversation,
  eq,
  fastAgentConversations,
  fastAgentMessages,
  fastAgentParentEvents,
  setSetupModeChoice,
  sql,
  userFactory,
} from '@roomote/db/server';
import type { SetupMode } from '@roomote/types';
import * as database from '@roomote/db/server';
import * as cloudAgents from '@roomote/cloud-agents/server';
import * as sdk from '@roomote/sdk/server';

import { registerExclusiveAutomationSettingsDatabaseLock } from '@/testing/exclusive-automation-settings-database-lock';

const mockAfter = vi.hoisted(() => vi.fn());

vi.mock('next/server', () => ({ after: mockAfter }));

import { scheduleWebFastAgentTurn } from './index';

registerExclusiveAutomationSettingsDatabaseLock();

const CLOSED_AT = '2026-01-02T00:00:00.000Z';
const BEFORE = '2026-01-01T00:00:00.000Z';
const AFTER = '2026-01-03T00:00:00.000Z';

describe('setup turns after guided setup was left', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .update(deploymentSettings)
      .set({ metadata: sql`${deploymentSettings.metadata} - 'setup_mode'` })
      .where(eq(deploymentSettings.id, 'default'));
  });

  /** Runs one turn; `mode` is stored while the turn waits for the lock. */
  async function run(input: {
    turnId: string;
    platformEventKind: 'setup' | 'input_response';
    userActionAt?: string;
    mode?: SetupMode;
    ordinarySession?: boolean;
  }) {
    const owner = await userFactory.create();
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        userId: owner.id,
        surface: 'web',
        workspaceId: owner.id,
        conversationId: crypto.randomUUID(),
      })
      .returning();
    const session = await ensureSessionForFastConversation(
      db,
      conversation!.id,
    );
    const answer = vi
      .spyOn(cloudAgents, 'answerFastAgentQuestion')
      .mockResolvedValue('');
    const release = Object.assign(vi.fn().mockResolvedValue(undefined), {
      signal: new AbortController().signal,
    });
    vi.spyOn(cloudAgents, 'acquireFastAgentTurnLock').mockImplementation(
      async () => {
        await setSetupModeChoice({
          mode: input.mode ?? 'manual',
          chosenAt: CLOSED_AT,
          setupSessionId: input.ordinarySession
            ? crypto.randomUUID()
            : session.id,
        });
        return release as never;
      },
    );
    mockAfter.mockReset();
    scheduleWebFastAgentTurn({
      userId: owner.id,
      delivery: {
        conversation: {
          surface: 'web',
          workspaceId: owner.id,
          conversationId: conversation!.conversationId,
        },
        adapter: { launchTask: vi.fn(), postReply: vi.fn() },
      },
      question: '<platform_event>{}</platform_event>',
      turnSource: 'platform_event',
      platformEventKind: input.platformEventKind,
      platformEventVisibility: 'required',
      ...(input.userActionAt ? { userActionAt: input.userActionAt } : {}),
      currentMessageId: `${input.turnId}:${crypto.randomUUID()}`,
      setupSession: !input.ordinarySession,
      durableSessionId: conversation!.id,
    });
    await mockAfter.mock.calls[0]![0]();

    const rows = await db
      .select()
      .from(fastAgentParentEvents)
      .where(eq(fastAgentParentEvents.conversationId, conversation!.id));
    const messages = await db
      .select()
      .from(fastAgentMessages)
      .where(eq(fastAgentMessages.conversationId, conversation!.id));
    return { answer, release, rows, messages };
  }

  it.each([
    {
      name: 'a setup turn',
      turnId: 'setup-event',
      platformEventKind: 'setup' as const,
      mode: 'manual' as const,
    },
    {
      name: 'a setup turn once setup is finished',
      turnId: 'setup-event',
      platformEventKind: 'setup' as const,
      mode: 'finished' as const,
    },
    {
      name: 'the answer to a guided card',
      turnId: 'setup-event',
      platformEventKind: 'setup' as const,
      userActionAt: BEFORE,
    },
    {
      name: 'a capability that completed by itself',
      turnId: 'capability-response',
      platformEventKind: 'input_response' as const,
      userActionAt: BEFORE,
    },
  ])('discards $name that was waiting to run', async ({ name: _, ...turn }) => {
    const { answer, release, rows, messages } = await run(turn);

    expect(answer).not.toHaveBeenCalled();
    expect(rows).toEqual([
      expect.objectContaining({
        deliveredAt: null,
        discardedAt: expect.any(Date),
        lastError: 'Setup left guided mode.',
      }),
    ]);
    expect(messages).toEqual([]);
    expect(release).toHaveBeenCalledOnce();
    expect(release).not.toHaveProperty('durableRowId');
  });

  it('skips a closed turn whose admission could not be stored', async () => {
    vi.spyOn(sdk, 'admitFastAgentInlineHumanTurn').mockRejectedValue(
      new Error('database unavailable'),
    );

    const { answer, release } = await run({
      turnId: 'setup-event',
      platformEventKind: 'setup',
    });

    expect(answer).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'a setup turn', platformEventKind: 'setup' as const },
    {
      name: 'an answer in an ordinary session',
      platformEventKind: 'input_response' as const,
      ordinarySession: true,
    },
  ])(
    'hands $name to the queue when the setup choice cannot be read',
    async ({ name: _, ...turn }) => {
      vi.spyOn(database, 'getSetupTurnsClosedAt').mockRejectedValue(
        new Error('database unavailable'),
      );

      const { answer, release, rows } = await run({ turnId: 'turn', ...turn });

      expect(answer).not.toHaveBeenCalled();
      expect(rows).toEqual([
        expect.objectContaining({
          claimedUntil: null,
          deliveredAt: null,
          discardedAt: null,
        }),
      ]);
      // Wakes the queue for the unclaimed row once the lock is free.
      expect(release).toHaveProperty('afterRelease', expect.any(Function));
      expect(release).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { name: 'skips a setup turn', ordinarySession: false, answers: 0 },
    {
      name: 'runs an answer in an ordinary session',
      ordinarySession: true,
      answers: 1,
    },
  ])(
    '$name when neither admission nor the setup choice is available',
    async ({ ordinarySession, answers }) => {
      vi.spyOn(sdk, 'admitFastAgentInlineHumanTurn').mockRejectedValue(
        new Error('database unavailable'),
      );
      vi.spyOn(database, 'getSetupTurnsClosedAt').mockRejectedValue(
        new Error('database unavailable'),
      );

      const { answer, release } = await run({
        turnId: 'turn',
        platformEventKind: 'input_response',
        ordinarySession,
      });

      expect(answer).toHaveBeenCalledTimes(answers);
      expect(release).toHaveBeenCalledOnce();
    },
  );

  it.each(['setup', 'input_response'] as const)(
    'runs a %s turn that answers a later submission',
    async (platformEventKind) => {
      const { answer, rows } = await run({
        turnId: 'answer',
        platformEventKind,
        userActionAt: AFTER,
      });

      expect(answer).toHaveBeenCalledOnce();
      expect(rows).toEqual([
        expect.objectContaining({
          discardedAt: null,
          event: expect.objectContaining({ userActionAt: AFTER }),
        }),
      ]);
    },
  );

  it('runs answers in an ordinary session', async () => {
    const { answer, rows } = await run({
      turnId: 'input-response',
      platformEventKind: 'input_response',
      userActionAt: BEFORE,
      ordinarySession: true,
    });

    expect(answer).toHaveBeenCalledOnce();
    expect(rows[0]?.discardedAt).toBeNull();
  });
});
