import {
  db,
  eq,
  fastAgentConversations,
  fastAgentMessages,
  fastAgentParentEvents,
  userFactory,
} from '@roomote/db/server';
import { ACP_ENVELOPE_EVENT_TYPES } from '@roomote/types';
import * as cloudAgents from '@roomote/cloud-agents/server';

const mockAfter = vi.hoisted(() => vi.fn());

vi.mock('next/server', () => ({ after: mockAfter }));

import { scheduleWebFastAgentTurn } from './index';

describe('settled setup turns', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function fixture() {
    const owner = await userFactory.create();
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        userId: owner.id,
        surface: 'web',
        workspaceId: owner.id,
        conversationId: crypto.randomUUID(),
        openCodeSessionId: 'opencode-session-1',
      })
      .returning();
    const turnId = `setup-event:${crypto.randomUUID()}`;
    const answer = vi
      .spyOn(cloudAgents, 'answerFastAgentQuestion')
      .mockResolvedValue('');
    vi.spyOn(cloudAgents, 'acquireFastAgentTurnLock').mockImplementation(
      async () =>
        Object.assign(vi.fn().mockResolvedValue(undefined), {
          signal: new AbortController().signal,
        }) as never,
    );
    const poll = async () => {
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
        platformEventKind: 'setup',
        platformEventVisibility: 'required',
        currentMessageId: turnId,
        skipIfTurnCompleted: { conversationId: conversation!.id, turnId },
        setupSession: true,
        durableSessionId: conversation!.id,
      });
      await mockAfter.mock.calls[0]![0]();
    };
    // The first run admits the durable row, then ends without a reply.
    await poll();
    expect(answer).toHaveBeenCalledOnce();

    return {
      conversationId: conversation!.id,
      turnId,
      answer,
      poll,
      settle: (values: Partial<typeof fastAgentParentEvents.$inferInsert>) =>
        db
          .update(fastAgentParentEvents)
          .set(values)
          .where(eq(fastAgentParentEvents.conversationId, conversation!.id)),
      messages: () =>
        db
          .select()
          .from(fastAgentMessages)
          .where(eq(fastAgentMessages.conversationId, conversation!.id)),
      conversation: () =>
        db.query.fastAgentConversations.findFirst({
          where: eq(fastAgentConversations.id, conversation!.id),
        }),
    };
  }

  it('reports a turn the queue gave up on once, without running it again', async () => {
    const { answer, conversation, messages, poll, settle, turnId } =
      await fixture();
    await settle({
      discardedAt: new Date(),
      lastError: 'Gave up after 20 delivery attempts. Last error: timeout',
    });

    await poll();
    await poll();

    expect(answer).toHaveBeenCalledOnce();
    expect(await messages()).toEqual([
      expect.objectContaining({
        turnId,
        role: 'assistant',
        eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
        metadata: expect.objectContaining({
          visibleInTranscript: true,
          purpose: 'closeout',
          setupTurnFailed: true,
        }),
      }),
    ]);
    // A following retry has to make sense to the model too.
    const [notice] = await messages();
    expect(await conversation()).toMatchObject({
      compatibilityMessages: [
        { role: 'assistant', content: notice!.contentBlocks },
      ],
      openCodeSessionId: null,
    });
  });

  it.each([
    {
      name: 'superseded',
      values: {
        discardedAt: new Date(),
        lastError: 'Superseded by a newer human message.',
      },
    },
    {
      name: 'interrupted',
      values: {
        discardedAt: new Date(),
        lastError: 'Turn interrupted without replay (turn_aborted).',
      },
    },
    { name: 'delivered', values: { deliveredAt: new Date() } },
  ])('stays quiet about a $name turn', async ({ values }) => {
    const { answer, conversation, messages, poll, settle } = await fixture();
    await settle(values);

    await poll();

    expect(answer).toHaveBeenCalledOnce();
    expect(await messages()).toEqual([]);
    expect(await conversation()).toMatchObject({
      compatibilityMessages: [],
      openCodeSessionId: 'opencode-session-1',
    });
  });

  it('stays quiet when the conversation has continued since', async () => {
    const { conversationId, messages, poll, settle } = await fixture();
    await settle({
      discardedAt: new Date(Date.now() - 60_000),
      lastError: 'Gave up after 20 delivery attempts.',
    });
    await db.insert(fastAgentMessages).values({
      conversationId,
      eventId: 'later-reply',
      turnId: 'later-turn',
      turnSeq: 0,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      metadata: { visibleInTranscript: true, purpose: 'closeout' },
      payload: {},
      source: 'web',
    });

    await poll();

    expect(await messages()).toHaveLength(1);
  });
});
