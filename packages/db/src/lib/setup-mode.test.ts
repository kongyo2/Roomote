import {
  createEmptySetupNewState,
  createSetupNewSetupSession,
  type SetupModeChoice,
  type SetupNewState,
} from '@roomote/types';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import { sessionFactory, userFactory } from '../fixtures/factories/index';
import {
  deploymentSettings,
  fastAgentConversations,
  sessions,
  users,
} from '../schema';

import {
  getSetupModeChoice,
  getSetupTurnsClosedAt,
  setSetupModeChoice,
} from './setup-mode';

const CHOSEN_AT = '2026-05-01T12:00:00.000Z';

const isDefaultSettings = eq(deploymentSettings.id, 'default');

describe('setup mode', () => {
  let originalSettings: typeof deploymentSettings.$inferSelect | undefined;
  let userId: string;
  let conversationIds: string[] = [];
  let sessionIds: string[] = [];

  beforeAll(async () => {
    originalSettings = await db.query.deploymentSettings.findFirst({
      where: isDefaultSettings,
    });
    userId = (await userFactory.create()).id;
  });

  beforeEach(async () => {
    conversationIds = [];
    sessionIds = [];
    await db.delete(deploymentSettings).where(isDefaultSettings);
  });

  afterEach(async () => {
    for (const id of sessionIds) {
      await db.delete(sessions).where(eq(sessions.id, id));
    }
    for (const id of conversationIds) {
      await db
        .delete(fastAgentConversations)
        .where(eq(fastAgentConversations.id, id));
    }
  });

  afterAll(async () => {
    await db.delete(deploymentSettings).where(isDefaultSettings);
    if (originalSettings) {
      await db.insert(deploymentSettings).values(originalSettings);
    }
    await db.delete(users).where(eq(users.id, userId));
  });

  async function createConversationSession() {
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        userId,
        surface: 'web',
        workspaceId: 'setup-mode-test',
        conversationId: crypto.randomUUID(),
      })
      .returning({ id: fastAgentConversations.id });
    conversationIds.push(conversation!.id);
    const session = await sessionFactory.create({
      fastConversationId: conversation!.id,
    });
    sessionIds.push(session.id);
    return { fastConversationId: conversation!.id, sessionId: session.id };
  }

  function stateLinkedTo(sessionId: string | null): SetupNewState {
    return {
      ...createEmptySetupNewState(),
      setupSession: sessionId
        ? createSetupNewSetupSession({ sessionId, startedAt: CHOSEN_AT })
        : null,
    };
  }

  async function storeSettings(
    values: Partial<typeof deploymentSettings.$inferInsert>,
  ) {
    await db.insert(deploymentSettings).values({ id: 'default', ...values });
  }

  function choice(
    mode: SetupModeChoice['mode'],
    setupSessionId: string | null = null,
  ): SetupModeChoice {
    return { mode, chosenAt: CHOSEN_AT, setupSessionId };
  }

  async function readSettings() {
    return db.query.deploymentSettings.findFirst({ where: isDefaultSettings });
  }

  describe('stored choice', () => {
    it('is null without a settings row, a choice, or a valid choice', async () => {
      await expect(getSetupModeChoice()).resolves.toBeNull();

      await storeSettings({ metadata: { other: true } });
      await expect(getSetupModeChoice()).resolves.toBeNull();

      await db
        .update(deploymentSettings)
        .set({
          metadata: { setup_mode: { mode: 'unknown', chosenAt: CHOSEN_AT } },
        })
        .where(isDefaultSettings);
      await expect(getSetupModeChoice()).resolves.toBeNull();
    });

    it('creates the settings row without completing setup', async () => {
      await setSetupModeChoice(choice('manual'));

      await expect(getSetupModeChoice()).resolves.toEqual(choice('manual'));
      await expect(readSettings()).resolves.toMatchObject({
        setupCompletedAt: null,
        setupNewState: null,
      });
    });

    it('replaces only its own metadata key', async () => {
      const setupNewState = stateLinkedTo(crypto.randomUUID());
      await storeSettings({
        metadata: { other: { nested: true }, flag: false },
        setupNewState,
      });

      await setSetupModeChoice(choice('guided', crypto.randomUUID()));
      await setSetupModeChoice(choice('finished'));

      const settings = await readSettings();
      expect(settings?.metadata).toEqual({
        other: { nested: true },
        flag: false,
        setup_mode: choice('finished'),
      });
      expect(settings?.setupNewState).toEqual(setupNewState);
    });

    it('takes part in the caller transaction', async () => {
      await expect(
        db.transaction(async (tx) => {
          await setSetupModeChoice(choice('manual'), tx);
          await expect(getSetupModeChoice(tx)).resolves.toEqual(
            choice('manual'),
          );
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');

      await expect(getSetupModeChoice()).resolves.toBeNull();
    });
  });

  describe('closed setup turns', () => {
    it('stays open without a settings row or a stored choice', async () => {
      const { fastConversationId, sessionId } =
        await createConversationSession();
      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();

      await storeSettings({ setupNewState: stateLinkedTo(sessionId) });
      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();
    });

    it('stays open in guided setup', async () => {
      const { fastConversationId, sessionId } =
        await createConversationSession();
      await storeSettings({ setupNewState: stateLinkedTo(sessionId) });
      await setSetupModeChoice(choice('guided', sessionId));

      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();
    });

    it.each(['manual', 'finished'] as const)(
      'closes only the setup conversation when setup is %s',
      async (mode) => {
        const setup = await createConversationSession();
        const other = await createConversationSession();
        await storeSettings({ setupNewState: stateLinkedTo(setup.sessionId) });
        await setSetupModeChoice(choice(mode, setup.sessionId));

        await expect(
          getSetupTurnsClosedAt(setup.fastConversationId),
        ).resolves.toBe(CHOSEN_AT);
        await expect(
          getSetupTurnsClosedAt(other.fastConversationId),
        ).resolves.toBeNull();
      },
    );

    it('recognizes the session from either the choice or the current link', async () => {
      const chosen = await createConversationSession();
      const linked = await createConversationSession();

      await storeSettings({ setupNewState: null });
      await setSetupModeChoice(choice('finished', chosen.sessionId));
      await expect(
        getSetupTurnsClosedAt(chosen.fastConversationId),
      ).resolves.toBe(CHOSEN_AT);
      await expect(
        getSetupTurnsClosedAt(linked.fastConversationId),
      ).resolves.toBeNull();

      await db
        .update(deploymentSettings)
        .set({ setupNewState: stateLinkedTo(linked.sessionId) })
        .where(isDefaultSettings);
      await expect(
        getSetupTurnsClosedAt(chosen.fastConversationId),
      ).resolves.toBe(CHOSEN_AT);
      await expect(
        getSetupTurnsClosedAt(linked.fastConversationId),
      ).resolves.toBe(CHOSEN_AT);

      await setSetupModeChoice(choice('manual'));
      await expect(
        getSetupTurnsClosedAt(linked.fastConversationId),
      ).resolves.toBe(CHOSEN_AT);
    });

    it('is null when no session is linked or the session is gone', async () => {
      const { fastConversationId, sessionId } =
        await createConversationSession();
      await setSetupModeChoice(choice('manual'));
      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();

      await setSetupModeChoice(choice('manual', sessionId));
      await db.delete(sessions).where(eq(sessions.id, sessionId));
      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();
    });

    it('ignores a stored session id that is not a session id', async () => {
      const { fastConversationId } = await createConversationSession();
      await setSetupModeChoice(choice('manual', 'not-a-uuid'));

      await expect(
        getSetupTurnsClosedAt(fastConversationId),
      ).resolves.toBeNull();
    });

    it('survives a concurrent write of stale setup state', async () => {
      const { fastConversationId, sessionId } =
        await createConversationSession();
      await storeSettings({ setupNewState: stateLinkedTo(null) });

      await db.transaction(async (tx) => {
        const [stale] = await tx
          .select({ setupNewState: deploymentSettings.setupNewState })
          .from(deploymentSettings)
          .where(isDefaultSettings);

        // A separate connection links the session and finishes setup.
        await db
          .update(deploymentSettings)
          .set({ setupNewState: stateLinkedTo(sessionId) })
          .where(isDefaultSettings);
        await setSetupModeChoice(choice('finished', sessionId));

        await tx
          .update(deploymentSettings)
          .set({
            setupNewState: { ...stale!.setupNewState!, setupGuidance: 'stale' },
          })
          .where(isDefaultSettings);
      });

      await expect(readSettings()).resolves.toMatchObject({
        setupNewState: { setupGuidance: 'stale', setupSession: null },
      });
      await expect(getSetupModeChoice()).resolves.toEqual(
        choice('finished', sessionId),
      );
      await expect(getSetupTurnsClosedAt(fastConversationId)).resolves.toBe(
        CHOSEN_AT,
      );
    });
  });
});
