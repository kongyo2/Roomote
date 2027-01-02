const {
  mockEnqueueTask,
  mockCancelTaskRunDirect,
  mockFinalizeWorkItemLaunched,
  mockClaimWorkItem,
  actualDbServer,
} = vi.hoisted(() => ({
  mockEnqueueTask: vi.fn(),
  mockCancelTaskRunDirect: vi.fn(),
  mockFinalizeWorkItemLaunched: vi.fn(),
  mockClaimWorkItem: vi.fn(),
  actualDbServer: {
    current: null as null | typeof import('@roomote/db/server'),
  },
}));

vi.mock('@roomote/github', () => ({
  getRepositoryEmptyStates: vi.fn(async () => new Map()),
}));

vi.mock('@roomote/gitea', () => ({
  normalizeGiteaBaseUrl: (value: string) =>
    value.startsWith('http') ? value : `https://${value}`,
  resolveGiteaBaseUrl: vi.fn(async () => 'https://gitea.example.com'),
  validateGiteaToken: vi.fn(async () => ({ status: 'valid' })),
}));

vi.mock('@roomote/cloud-agents/server', () => ({
  enqueueTask: mockEnqueueTask,
}));

vi.mock('@roomote/db/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/db/server')>();
  actualDbServer.current = actual;
  return {
    ...actual,
    cancelTaskRunDirect: mockCancelTaskRunDirect,
    finalizeWorkItemLaunched: mockFinalizeWorkItemLaunched,
    claimWorkItem: mockClaimWorkItem,
  };
});

vi.mock('@roomote/slack', () => ({
  SlackNotifier: vi.fn(),
}));

vi.mock('@roomote/communication/telegram-provider', () => ({
  TelegramCommunicationProvider: vi.fn(),
}));

vi.mock('@roomote/communication/discord-provider', () => ({
  DiscordCommunicationProvider: vi.fn(),
}));

vi.mock('@roomote/sdk/server', () => ({
  createTeamsCommunicationProviderFromRuntimeCredentials: vi.fn(
    async () => null,
  ),
  findTelegramPrimaryChatId: vi.fn(async () => null),
  findDiscordDefaultDestination: vi.fn(async () => null),
  findDiscordUserMappingByRoomoteUserId: vi.fn(async () => null),
  findTeamsPrimaryConversation: vi.fn(async () => null),
  recordSlackConversationMessageBestEffort: vi.fn(),
}));

vi.mock('@/lib/server/source-control-provider', () => ({
  resolveEnvironmentSourceControlProvider: vi.fn(async () => null),
}));

vi.mock('@/lib/server', () => ({
  getLatestTaskRunsByTaskId: vi.fn(),
  getRepositories: vi.fn(),
  getRequestInviteToken: vi.fn(async () => null),
  getSourceControlConnectionSummary: vi.fn(),
  isSetupTokenRequired: vi.fn(() => false),
  isSetupTokenValid: vi.fn(() => true),
  assertSetupTokenValid: vi.fn(),
}));

vi.mock('@/lib/repositories', () => ({
  areAllRepositoriesEmpty: vi.fn(),
}));

vi.mock('@/lib/setup-new', () => ({
  findMatchingSetupNewEnvironment: vi.fn(),
  isSetupNewOnboardingFailureStatus: vi.fn(),
  isSetupNewOnboardingSuccessStatus: vi.fn(),
  isSetupNewOnboardingTerminalSuccessStatus: vi.fn(),
  normalizeRepositorySelection: vi.fn(),
}));

vi.mock('../environment-variables', () => ({
  upsertDeploymentEnvironmentVariables: vi.fn(),
  getPersistedEnvironmentVariableNames: vi.fn(async () => []),
  getPersistedEnvironmentVariableValues: vi.fn(async () => ({})),
}));

vi.mock('../task-suggestions', () => ({
  triggerTaskSuggestionsCommand: vi.fn(),
}));

vi.mock('../setup/shared', () => ({
  assertAdmin: vi.fn(),
  ensureDefaultSetupAgents: vi.fn(),
  getSetupBaseStatus: vi.fn(),
  getSetupBootstrapState: vi.fn(),
}));

vi.mock('../compute/compute-provisioning', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../compute/compute-provisioning')>();

  return {
    ...actual,
    runComputeProvisioning: vi.fn(async () => undefined),
  };
});

import {
  db,
  eq,
  inArray,
  workItems,
  tasks,
  users,
  environments,
  environmentFactory,
  taskFactory,
  userFactory,
  WORK_ITEM_LAUNCH_STALE_CLAIM_MS,
} from '@roomote/db/server';

import { launchQueuedSetupTasksIfReady } from './index';

const STALE_CLAIM_AT = new Date(
  Date.now() - WORK_ITEM_LAUNCH_STALE_CLAIM_MS - 60_000,
);

describe('launchQueuedSetupTasksIfReady (fenced onboarding-queue launch)', () => {
  const workItemIds: string[] = [];
  const taskIds: string[] = [];
  let environmentId: string;
  let selectedByUserId: string;
  let setupOnboardingTaskId: string;

  async function seedLaunchTargetTaskId(): Promise<string> {
    const task = await taskFactory.create({});
    taskIds.push(task.id);
    return task.id;
  }

  async function seedOnboardingItem(overrides?: {
    sortOrder?: number;
    status?: 'open' | 'launching' | 'launched';
    launchClaimedAt?: Date | null;
    sourceWorkItemId?: string | null;
    launchedTaskId?: string | null;
    selectedByUserId?: string | null;
  }): Promise<string> {
    const [row] = await db
      .insert(workItems)
      .values({
        kind: 'onboarding',
        sourceTaskId: setupOnboardingTaskId,
        selectedByUserId:
          overrides?.selectedByUserId === undefined
            ? selectedByUserId
            : overrides.selectedByUserId,
        sourceWorkItemId: overrides?.sourceWorkItemId ?? null,
        title: 'Queued onboarding task',
        executionPrompt: 'Do the queued onboarding work.',
        sortOrder: overrides?.sortOrder ?? workItemIds.length,
        status: overrides?.status ?? 'open',
        launchClaimedAt: overrides?.launchClaimedAt ?? null,
        launchedTaskId: overrides?.launchedTaskId ?? null,
      })
      .returning({ id: workItems.id });

    const id = row!.id;
    workItemIds.push(id);
    return id;
  }

  async function seedSuggestionItem(overrides?: {
    sortOrder?: number;
    status?: 'open' | 'launching' | 'launched' | 'dismissed';
    launchClaimedAt?: Date | null;
    dismissedAt?: Date | null;
  }): Promise<string> {
    const [row] = await db
      .insert(workItems)
      .values({
        kind: 'suggestion',
        sourceTaskId: setupOnboardingTaskId,
        title: 'Source suggestion',
        brief: 'The suggestion the onboarding copy was derived from.',
        sortOrder: overrides?.sortOrder ?? 100 + workItemIds.length,
        status: overrides?.status ?? 'open',
        launchClaimedAt: overrides?.launchClaimedAt ?? null,
        dismissedAt: overrides?.dismissedAt ?? null,
      })
      .returning({ id: workItems.id });

    const id = row!.id;
    workItemIds.push(id);
    return id;
  }

  async function readRow(id: string) {
    const [row] = await db
      .select({
        status: workItems.status,
        launchClaimedAt: workItems.launchClaimedAt,
        launchedTaskId: workItems.launchedTaskId,
        launchedAt: workItems.launchedAt,
        targetEnvironmentId: workItems.targetEnvironmentId,
        dismissedAt: workItems.dismissedAt,
        failedAt: workItems.failedAt,
        launchError: workItems.launchError,
      })
      .from(workItems)
      .where(eq(workItems.id, id))
      .limit(1);
    return row;
  }

  function launch() {
    return launchQueuedSetupTasksIfReady({
      setupOnboardingTaskId,
      matchingEnvironmentId: environmentId,
    });
  }

  beforeEach(async () => {
    vi.clearAllMocks();

    mockFinalizeWorkItemLaunched.mockReset();
    mockFinalizeWorkItemLaunched.mockImplementation((tx, params) =>
      actualDbServer.current!.finalizeWorkItemLaunched(tx, params),
    );
    mockClaimWorkItem.mockReset();
    mockClaimWorkItem.mockImplementation((tx, params) =>
      actualDbServer.current!.claimWorkItem(tx, params),
    );

    const user = await userFactory.create({});
    selectedByUserId = user.id;

    const environment = await environmentFactory.create({
      createdByUserId: selectedByUserId,
    });
    environmentId = environment.id;

    const setupTask = await taskFactory.create({});
    setupOnboardingTaskId = setupTask.id;
    taskIds.push(setupTask.id);
  });

  afterEach(async () => {
    if (workItemIds.length > 0) {
      await db.delete(workItems).where(inArray(workItems.id, workItemIds));
      workItemIds.length = 0;
    }
    if (taskIds.length > 0) {
      await db.delete(tasks).where(inArray(tasks.id, taskIds));
      taskIds.length = 0;
    }
    if (environmentId) {
      await db.delete(environments).where(eq(environments.id, environmentId));
    }
    if (selectedByUserId) {
      await db.delete(users).where(eq(users.id, selectedByUserId));
    }
  });

  it('claims and launches every open queued onboarding item', async () => {
    const itemA = await seedOnboardingItem({ sortOrder: 0 });
    const itemB = await seedOnboardingItem({ sortOrder: 1 });
    const itemC = await seedOnboardingItem({ sortOrder: 2 });

    const launchedTaskIds = [
      await seedLaunchTargetTaskId(),
      await seedLaunchTargetTaskId(),
      await seedLaunchTargetTaskId(),
    ];
    let call = 0;
    mockEnqueueTask.mockImplementation(async () => ({
      taskId: launchedTaskIds[call++],
      id: `task-run-${call}`,
    }));

    await launch();

    expect(mockEnqueueTask).toHaveBeenCalledTimes(3);
    for (const id of [itemA, itemB, itemC]) {
      const row = await readRow(id);
      expect(row?.status).toBe('launched');
      expect(row?.launchedTaskId).not.toBeNull();
      expect(row?.launchClaimedAt).toBeNull();
      expect(row?.targetEnvironmentId).toBe(environmentId);
    }
  });

  it('skips a fresh launching item but recovers a stale one', async () => {
    const freshClaimAt = new Date();
    const openItem = await seedOnboardingItem({ sortOrder: 0 });
    const freshItem = await seedOnboardingItem({
      sortOrder: 1,
      status: 'launching',
      launchClaimedAt: freshClaimAt,
    });
    const staleItem = await seedOnboardingItem({
      sortOrder: 2,
      status: 'launching',
      launchClaimedAt: STALE_CLAIM_AT,
    });

    const launchedTaskIds = [
      await seedLaunchTargetTaskId(),
      await seedLaunchTargetTaskId(),
    ];
    let call = 0;
    mockEnqueueTask.mockImplementation(async () => ({
      taskId: launchedTaskIds[call++],
      id: `task-run-${call}`,
    }));

    await launch();

    expect(mockEnqueueTask).toHaveBeenCalledTimes(2);

    expect((await readRow(openItem))?.status).toBe('launched');

    const recovered = await readRow(staleItem);
    expect(recovered?.status).toBe('launched');
    expect(recovered?.launchedTaskId).not.toBeNull();

    const skipped = await readRow(freshItem);
    expect(skipped?.status).toBe('launching');
    expect(skipped?.launchedTaskId).toBeNull();
    expect(skipped?.launchClaimedAt?.getTime()).toBe(freshClaimAt.getTime());
  });

  it('finalizes the onboarding item and mirrors the launched state onto its suggestion', async () => {
    const suggestionId = await seedSuggestionItem({ status: 'open' });
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      sourceWorkItemId: suggestionId,
    });

    const launchedTaskId = await seedLaunchTargetTaskId();
    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-1',
    });

    await launch();

    const onboarding = await readRow(onboardingId);
    expect(onboarding?.status).toBe('launched');
    expect(onboarding?.launchedTaskId).toBe(launchedTaskId);
    expect(onboarding?.targetEnvironmentId).toBe(environmentId);
    expect(onboarding?.launchClaimedAt).toBeNull();

    const suggestion = await readRow(suggestionId);
    expect(suggestion?.status).toBe('launched');
    expect(suggestion?.launchedTaskId).toBe(launchedTaskId);
    expect(suggestion?.launchClaimedAt).toBeNull();
  });

  it('mirrors a dismissed suggestion to launched and clears its dismissal', async () => {
    const suggestionId = await seedSuggestionItem({
      status: 'dismissed',
      dismissedAt: new Date(),
    });
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      sourceWorkItemId: suggestionId,
    });

    const launchedTaskId = await seedLaunchTargetTaskId();
    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-1',
    });

    await launch();

    expect((await readRow(onboardingId))?.status).toBe('launched');

    const suggestion = await readRow(suggestionId);
    expect(suggestion?.status).toBe('launched');
    expect(suggestion?.launchedTaskId).toBe(launchedTaskId);
    expect(suggestion?.dismissedAt).toBeNull();
  });

  it('does not stomp state when its claim token was superseded before finalize (fencing), and cancels the orphaned run', async () => {
    const onboardingId = await seedOnboardingItem({ sortOrder: 0 });
    const supersededClaimAt = new Date(Date.now() + 5_000);
    const launchedTaskId = await seedLaunchTargetTaskId();

    mockCancelTaskRunDirect.mockResolvedValue(true);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    mockEnqueueTask.mockImplementationOnce(async () => {
      await db
        .update(workItems)
        .set({ launchClaimedAt: supersededClaimAt })
        .where(eq(workItems.id, onboardingId));
      return { taskId: launchedTaskId, id: 909 };
    });

    try {
      await launch();

      const row = await readRow(onboardingId);
      expect(row?.status).toBe('launching');
      expect(row?.launchedTaskId).toBeNull();
      expect(row?.targetEnvironmentId).toBeNull();
      expect(row?.launchClaimedAt?.getTime()).toBe(supersededClaimAt.getTime());

      expect(mockCancelTaskRunDirect).toHaveBeenCalledWith(
        expect.objectContaining({ runId: 909 }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('orphaned run canceled'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('leaves a suggestion held under another surface fresh claim untouched while still finalizing the onboarding item', async () => {
    const suggestionClaimAt = new Date();
    const suggestionId = await seedSuggestionItem({
      status: 'launching',
      launchClaimedAt: suggestionClaimAt,
    });
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      sourceWorkItemId: suggestionId,
    });

    const launchedTaskId = await seedLaunchTargetTaskId();
    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-1',
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      const onboarding = await readRow(onboardingId);
      expect(onboarding?.status).toBe('launched');
      expect(onboarding?.launchedTaskId).toBe(launchedTaskId);

      const suggestion = await readRow(suggestionId);
      expect(suggestion?.status).toBe('launching');
      expect(suggestion?.launchedTaskId).toBeNull();
      expect(suggestion?.launchClaimedAt?.getTime()).toBe(
        suggestionClaimAt.getTime(),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('another surface holds a fresh claim'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('releases the claim back to open when the enqueue fails and logs the failure', async () => {
    const onboardingId = await seedOnboardingItem({ sortOrder: 0 });

    mockEnqueueTask.mockRejectedValue(new Error('enqueue failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      const row = await readRow(onboardingId);
      expect(row?.status).toBe('open');
      expect(row?.launchClaimedAt).toBeNull();
      expect(row?.launchedTaskId).toBeNull();
      expect(row?.targetEnvironmentId).toBeNull();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('enqueue failed'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('terminally fails an orphaned item instead of retrying it', async () => {
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      selectedByUserId: null,
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      const row = await readRow(onboardingId);
      expect(row?.status).toBe('failed');
      expect(row?.failedAt).not.toBeNull();
      expect(row?.launchError).toBe('Queued setup task has no selecting user.');
      expect(row?.launchClaimedAt).toBeNull();
      expect(mockEnqueueTask).not.toHaveBeenCalled();

      await launch();
      expect(mockEnqueueTask).not.toHaveBeenCalled();
      expect((await readRow(onboardingId))?.status).toBe('failed');
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('best-effort cancels the run and keeps the claim when finalize throws after enqueue', async () => {
    const onboardingId = await seedOnboardingItem({ sortOrder: 0 });
    const launchedTaskId = await seedLaunchTargetTaskId();

    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-throw',
    });
    mockCancelTaskRunDirect.mockResolvedValue(true);

    mockFinalizeWorkItemLaunched.mockImplementationOnce(async () => {
      throw new Error('finalize transient failure');
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      expect(mockCancelTaskRunDirect).toHaveBeenCalledWith(
        expect.objectContaining({ runId: 'task-run-throw' }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('orphaned run canceled'),
      );

      const row = await readRow(onboardingId);
      expect(row?.status).toBe('launching');
      expect(row?.launchClaimedAt).not.toBeNull();
      expect(row?.launchedTaskId).toBeNull();
      expect(row?.targetEnvironmentId).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps a finalized launch when the suggestion mirror throws', async () => {
    const suggestionId = await seedSuggestionItem({ status: 'open' });
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      sourceWorkItemId: suggestionId,
    });

    const launchedTaskId = await seedLaunchTargetTaskId();
    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-mirror',
    });

    mockClaimWorkItem.mockImplementation((tx, params) => {
      if (params.additionalClaimableStatuses) {
        throw new Error('suggestion mirror claim failure');
      }
      return actualDbServer.current!.claimWorkItem(tx, params);
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      const onboarding = await readRow(onboardingId);
      expect(onboarding?.status).toBe('launched');
      expect(onboarding?.launchedTaskId).toBe(launchedTaskId);
      expect(onboarding?.targetEnvironmentId).toBe(environmentId);
      expect(onboarding?.launchClaimedAt).toBeNull();

      expect(mockCancelTaskRunDirect).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed to mirror launched state'),
      );

      const suggestion = await readRow(suggestionId);
      expect(suggestion?.status).toBe('open');
      expect(suggestion?.launchedTaskId).toBeNull();
      expect(suggestion?.launchClaimedAt).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('rolls back the suggestion claim when the mirror finalize throws', async () => {
    const suggestionId = await seedSuggestionItem({ status: 'open' });
    const onboardingId = await seedOnboardingItem({
      sortOrder: 0,
      sourceWorkItemId: suggestionId,
    });

    const launchedTaskId = await seedLaunchTargetTaskId();
    mockEnqueueTask.mockResolvedValue({
      taskId: launchedTaskId,
      id: 'task-run-mirror-finalize-throw',
    });

    mockFinalizeWorkItemLaunched.mockImplementation((tx, params) => {
      if (params.clearDismissedAt && !params.targetEnvironmentId) {
        throw new Error('suggestion mirror finalize failure');
      }
      return actualDbServer.current!.finalizeWorkItemLaunched(tx, params);
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await launch();

      const onboarding = await readRow(onboardingId);
      expect(onboarding?.status).toBe('launched');
      expect(onboarding?.launchedTaskId).toBe(launchedTaskId);
      expect(onboarding?.targetEnvironmentId).toBe(environmentId);
      expect(onboarding?.launchClaimedAt).toBeNull();

      const suggestion = await readRow(suggestionId);
      expect(suggestion?.status).toBe('open');
      expect(suggestion?.launchClaimedAt).toBeNull();
      expect(suggestion?.launchedTaskId).toBeNull();

      expect(mockCancelTaskRunDirect).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed to mirror launched state'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
