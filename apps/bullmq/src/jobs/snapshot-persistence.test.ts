import {
  db,
  eq,
  runFactory,
  taskFactory,
  taskRuns,
  taskRunEvents,
} from '@roomote/db/server';
import { RunStatus, TaskPayloadKind } from '@roomote/types';

const { mockGetInstanceStatus, mockCreateSnapshot } = vi.hoisted(() => ({
  mockGetInstanceStatus: vi.fn(),
  mockCreateSnapshot: vi.fn(),
}));

vi.mock('@roomote/compute-providers', () => ({
  createComputeProviderClient: () => ({
    vendor: 'modal',
    getInstanceStatus: mockGetInstanceStatus,
    createSnapshot: mockCreateSnapshot,
    findSnapshotBySourceInstance: undefined,
  }),
}));

vi.mock('@roomote/linear', () => ({
  drainLinearMessagesToResumeRun: vi.fn().mockResolvedValue({ resumed: false }),
}));

vi.mock('@roomote/slack', () => ({
  drainSlackMessagesToResumeRun: vi.fn().mockResolvedValue({ resumed: false }),
}));

vi.mock('@roomote/sdk/server', () => ({
  finalizeGithubPrReviewForExitedRun: vi.fn().mockResolvedValue(undefined),
  maybeEnqueueBrainMemoryForCompletedRun: vi.fn().mockResolvedValue(undefined),
  withSandboxServerRpcClient: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../compute-provider-usage', () => ({
  tryRecordComputeProviderUsage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../monitoring/sentry', () => ({
  captureBullMqMessage: vi.fn(),
}));

import { finalizeGithubPrReviewForExitedRun } from '@roomote/sdk/server';

import { snapshotJob } from './snapshot';

const SANDBOX_ID = 'sb-persistence-regression';

async function createIdleRunAwaitingSnapshot() {
  const task = await taskFactory.create();

  return runFactory.create({
    taskId: task.id,
    payloadKind: TaskPayloadKind.StandardTask,
    payload: { repo: 'test/repo', description: 'snapshot persistence' },
    status: RunStatus.Idle,
    vendor: 'modal',
    machineId: SANDBOX_ID,
    snapshotRequestedAt: new Date(),
    sleepRequestedAt: new Date(),
  });
}

function buildJob(runId: number, attemptsMade: number) {
  return {
    id: `due_sleep-${runId}`,
    attemptsMade,
    opts: { attempts: 3 },
    data: {
      runId,
      sandboxId: SANDBOX_ID,
      snapshotIntentId: `due_sleep-${runId}`,
      triggerPath: 'due_sleep',
    },
  } as never;
}

async function readRun(runId: number) {
  const row = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });

  if (!row) {
    throw new Error(`Task run #${runId} disappeared`);
  }

  return row;
}

function startStalledAttempt(runId: number, snapshotId: string) {
  mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
    await onSnapshotCreated?.(snapshotId);
    return new Promise(() => {});
  });

  void snapshotJob(buildJob(runId, 0)).catch(() => {});
}

async function waitForSnapshotId(runId: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const row = await readRun(runId);

    if (row.snapshotId) {
      return row;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`Snapshot id was never persisted for task run #${runId}`);
}

describe('snapshot id persistence (real database)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('records the snapshot id while the attempt is still in flight', async () => {
    const run = await createIdleRunAwaitingSnapshot();

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    startStalledAttempt(run.id, 'im-incident-replay');

    const inFlight = await waitForSnapshotId(run.id);

    expect(inFlight.snapshotId).toBe('im-incident-replay');
    expect(inFlight.snapshotCreatedAt).toBeInstanceOf(Date);
    expect(inFlight.snapshotFailedAt).toBeNull();
    expect(inFlight.status).toBe(RunStatus.Idle);
  });

  it('finalizes a redelivered attempt from the persisted id instead of failing on the stopped sandbox', async () => {
    const run = await createIdleRunAwaitingSnapshot();

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    startStalledAttempt(run.id, 'im-incident-replay');

    const persisted = await waitForSnapshotId(run.id);
    const originalCreatedAt = persisted.snapshotCreatedAt;

    vi.clearAllMocks();
    mockGetInstanceStatus.mockResolvedValue({ status: 'stopped' });

    await snapshotJob(buildJob(run.id, 1));

    const finalized = await readRun(run.id);

    expect(finalized.status).toBe(RunStatus.Completed);
    expect(finalized.snapshotId).toBe('im-incident-replay');
    expect(finalized.snapshotFailedAt).toBeNull();
    expect(finalized.sleepAt).toBeNull();
    expect(mockCreateSnapshot).not.toHaveBeenCalled();
    expect(mockGetInstanceStatus).not.toHaveBeenCalled();
    expect(finalized.snapshotCreatedAt?.toISOString()).toBe(
      originalCreatedAt?.toISOString(),
    );

    const events = await db.query.taskRunEvents.findMany({
      where: eq(taskRunEvents.runId, run.id),
    });
    const decisions = events.map((event) => event.details?.decision);

    expect(decisions).toContain('persist_snapshot_id_before_teardown');
    expect(decisions).toContain('reuse_persisted_snapshot');
  });

  it('finalizes in place when the attempt fails after the id was recorded', async () => {
    const run = await createIdleRunAwaitingSnapshot();

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
      await onSnapshotCreated?.('im-teardown-failure');
      throw new Error('teardown exploded');
    });

    await snapshotJob(buildJob(run.id, 2));

    const finalized = await readRun(run.id);

    expect(finalized.status).toBe(RunStatus.Completed);
    expect(finalized.snapshotId).toBe('im-teardown-failure');
    expect(finalized.snapshotFailedAt).toBeNull();

    const events = await db.query.taskRunEvents.findMany({
      where: eq(taskRunEvents.runId, run.id),
    });

    expect(events.map((event) => event.details?.decision)).toContain(
      'recover_persisted_snapshot_after_failure',
    );
  });

  function claimRowMidFlight(runId: number, winnerCreatedAt: Date) {
    return async (
      snapshotId: string,
      onSnapshotCreated?: (id: string) => Promise<void>,
    ) => {
      await db
        .update(taskRuns)
        .set({ snapshotId: 'im-winner', snapshotCreatedAt: winnerCreatedAt })
        .where(eq(taskRuns.id, runId));
      await onSnapshotCreated?.(snapshotId);
    };
  }

  it('finalizes the winning id when a concurrent attempt claims the row mid-flight', async () => {
    const run = await createIdleRunAwaitingSnapshot();
    const winnerCreatedAt = new Date('2026-04-24T06:29:00.000Z');
    const claim = claimRowMidFlight(run.id, winnerCreatedAt);

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
      await claim('im-loser', onSnapshotCreated);
      return { snapshotId: 'im-loser' };
    });

    await snapshotJob(buildJob(run.id, 0));

    const finalized = await readRun(run.id);

    expect(finalized.snapshotId).toBe('im-winner');
    expect(finalized.snapshotCreatedAt?.toISOString()).toBe(
      winnerCreatedAt.toISOString(),
    );
    expect(finalized.status).toBe(RunStatus.Completed);
  });

  it('finalizes the winning id when a losing attempt then fails during teardown', async () => {
    const run = await createIdleRunAwaitingSnapshot();
    const winnerCreatedAt = new Date('2026-04-24T06:29:00.000Z');
    const claim = claimRowMidFlight(run.id, winnerCreatedAt);

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
      await claim('im-loser', onSnapshotCreated);
      throw new Error('teardown exploded');
    });

    await snapshotJob(buildJob(run.id, 2));

    const finalized = await readRun(run.id);

    expect(finalized.snapshotId).toBe('im-winner');
    expect(finalized.snapshotCreatedAt?.toISOString()).toBe(
      winnerCreatedAt.toISOString(),
    );
    expect(finalized.status).toBe(RunStatus.Completed);
  });

  it('does not let a losing concurrent attempt overwrite the recorded snapshot', async () => {
    const run = await createIdleRunAwaitingSnapshot();

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    startStalledAttempt(run.id, 'im-first-writer');

    await waitForSnapshotId(run.id);

    vi.clearAllMocks();
    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
      await onSnapshotCreated?.('im-second-writer');
      return { snapshotId: 'im-second-writer' };
    });

    await snapshotJob(buildJob(run.id, 1));

    const finalized = await readRun(run.id);

    expect(finalized.snapshotId).toBe('im-first-writer');
    expect(mockCreateSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'stays open when a turn starts during the snapshot',
      phases: ['waiting_for_prompt', 'running'],
      settled: false,
    },
    {
      name: 'stays open when the teardown stops a worker mid-turn',
      phases: ['running', 'shutting_down'],
      settled: false,
    },
    {
      name: 'settles when the turn ends during the snapshot',
      phases: ['running', 'waiting_for_prompt'],
      settled: true,
    },
    {
      name: 'settles when the turn is canceled during the snapshot',
      phases: ['running', 'stopped'],
      settled: true,
    },
    {
      name: 'settles when a question is canceled during the snapshot',
      phases: ['waiting_for_user_input', 'stopped'],
      settled: true,
    },
    {
      name: 'settles when the teardown stops a waiting worker',
      phases: ['waiting_for_prompt', 'shutting_down'],
      settled: true,
    },
  ])('GitHub review $name', async ({ phases, settled }) => {
    const [phaseAtJobStart, phaseAfterSnapshot] = phases;
    const run = await createIdleRunAwaitingSnapshot();
    const setPhase = (taskPhase: string | undefined) =>
      db.update(taskRuns).set({ taskPhase }).where(eq(taskRuns.id, run.id));
    await setPhase(phaseAtJobStart);

    mockGetInstanceStatus.mockResolvedValue({ status: 'running' });
    mockCreateSnapshot.mockImplementation(async ({ onSnapshotCreated }) => {
      await onSnapshotCreated?.('im-review');
      await setPhase(phaseAfterSnapshot);
      return { snapshotId: 'im-review' };
    });

    await snapshotJob(buildJob(run.id, 0));

    const finalized = await readRun(run.id);
    expect(finalized.status).toBe(RunStatus.Completed);
    expect(finalized.taskPhase).toBeNull();
    expect(vi.mocked(finalizeGithubPrReviewForExitedRun).mock.calls).toEqual(
      settled ? [[run.id]] : [],
    );
  });
});
