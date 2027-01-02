import {
  db,
  eq,
  inArray,
  trackedMessages,
  workItems,
} from '@roomote/db/server';

import { claimTelegramSuggestionLaunch } from '../setup-suggestions';
import { claimCurrentThreadSuggestionByMessage } from '../../tasks/current-thread-suggestion-reaction';

describe('claimTelegramSuggestionLaunch (work_items launch CAS)', () => {
  const workItemIds: string[] = [];
  const chatId = `telegram-chat-${Date.now()}`;

  async function seedSuggestionWorkItem(overrides?: {
    status?: 'open' | 'launching' | 'launched';
    launchClaimedAt?: Date | null;
    channelId?: string;
    launchRouting?: 'router';
    launchTarget?: string;
    originSessionId?: string;
  }): Promise<string> {
    const [row] = await db
      .insert(workItems)
      .values({
        kind: 'suggestion',
        title: 'Fix the flaky test',
        brief: 'The retry loop never terminates.',
        investigationContext: 'See CI run 42.',
        targetRepositoryFullName: 'acme/app',
        sortOrder: workItemIds.length,
        status: overrides?.status ?? 'open',
        launchClaimedAt: overrides?.launchClaimedAt ?? null,
      })
      .returning({ id: workItems.id });

    const workItemId = row!.id;
    workItemIds.push(workItemId);

    await db.insert(trackedMessages).values({
      surface: 'telegram',
      kind: 'suggestion_card',
      dedupeKey: `${overrides?.channelId ?? chatId}:${workItemId}`,
      channelId: overrides?.channelId ?? chatId,
      messageTs: `msg:${workItemId}`,
      workItemId,
      metadata: {
        suggestionType: 'setup_onboarding',
        suggestionKey: `source-task:${workItemId}`,
        ...(overrides?.originSessionId
          ? { originSessionId: overrides.originSessionId }
          : {}),
        ...(overrides?.launchRouting
          ? { launchRouting: overrides.launchRouting }
          : {}),
        ...(overrides?.launchTarget
          ? { launchTarget: overrides.launchTarget }
          : {}),
      },
    });

    return workItemId;
  }

  afterEach(async () => {
    if (workItemIds.length > 0) {
      await db
        .delete(trackedMessages)
        .where(inArray(trackedMessages.workItemId, workItemIds));
      await db.delete(workItems).where(inArray(workItems.id, workItemIds));
      workItemIds.length = 0;
    }
  });

  it('claims an open work item exactly once and flips it to launching', async () => {
    const workItemId = await seedSuggestionWorkItem({
      originSessionId: 'session-card',
    });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).not.toBeNull();
    expect(claimed?.id).toBe(workItemId);
    expect(claimed?.title).toBe('Fix the flaky test');
    expect(claimed?.originSessionId).toBe('session-card');
    expect(claimed?.sourceTaskId).toBeNull();

    const [row] = await db
      .select({
        status: workItems.status,
        launchClaimedAt: workItems.launchClaimedAt,
      })
      .from(workItems)
      .where(eq(workItems.id, workItemId))
      .limit(1);

    expect(row?.status).toBe('launching');
    expect(row?.launchClaimedAt).toBeInstanceOf(Date);
    expect(claimed?.launchClaimedAt.getTime()).toBe(
      row?.launchClaimedAt?.getTime(),
    );
  });

  it('retains the taskless origin through the shared message-reaction claim', async () => {
    const workItemId = await seedSuggestionWorkItem({
      originSessionId: 'session-card',
    });
    const claimed = await claimCurrentThreadSuggestionByMessage({
      surface: 'telegram',
      channelId: chatId,
      messageId: `msg:${workItemId}`,
    });
    expect(claimed).toMatchObject({
      outcome: 'claimed',
      suggestion: {
        id: workItemId,
        sourceTaskId: null,
        originSessionId: 'session-card',
      },
    });
  });

  it('returns null for a second claim (double-tap is a no-op)', async () => {
    const workItemId = await seedSuggestionWorkItem();

    const first = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });
    const second = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });

  it('discards pinned metadata for router-launched suggestion cards', async () => {
    const workItemId = await seedSuggestionWorkItem({
      launchRouting: 'router',
    });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).toMatchObject({
      investigationContext: null,
      targetRepositoryFullName: null,
      targetEnvironmentId: null,
      usesRouterLaunch: true,
    });
    expect(claimed?.launchTarget).toBeUndefined();
  });

  it("keeps the card's explicit launch target so a deleted environment fails loudly", async () => {
    const workItemId = await seedSuggestionWorkItem({
      launchTarget: '11111111-1111-4111-8111-111111111111',
    });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).toMatchObject({
      launchTarget: '11111111-1111-4111-8111-111111111111',
      usesRouterLaunch: false,
    });
  });

  it('does not claim a launched work item', async () => {
    const workItemId = await seedSuggestionWorkItem({ status: 'launched' });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).toBeNull();
  });

  it('recovers a stale claim older than the 10-minute window', async () => {
    const staleClaimedAt = new Date(Date.now() - 11 * 60 * 1000);
    const workItemId = await seedSuggestionWorkItem({
      status: 'launching',
      launchClaimedAt: staleClaimedAt,
    });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).not.toBeNull();
    expect(claimed?.id).toBe(workItemId);
  });

  it('does not claim when the tracked card belongs to another chat', async () => {
    const workItemId = await seedSuggestionWorkItem({
      channelId: `other-chat-${Date.now()}`,
    });

    const claimed = await claimTelegramSuggestionLaunch({
      suggestionId: workItemId,
      chatId,
    });

    expect(claimed).toBeNull();

    const [row] = await db
      .select({ status: workItems.status })
      .from(workItems)
      .where(eq(workItems.id, workItemId))
      .limit(1);
    expect(row?.status).toBe('open');
  });
});
