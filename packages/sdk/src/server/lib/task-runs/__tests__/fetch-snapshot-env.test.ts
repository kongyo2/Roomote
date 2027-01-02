import type { AuthTokenContext, RunTokenContext } from '@roomote/types';

const {
  mockFindFirst,
  mockFetchResolvedRuntimeEnvVars,
  mockCreateSourceControlTokenForTaskRun,
  mockResolveTaskRunSourceControlProviders,
} = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockFetchResolvedRuntimeEnvVars: vi.fn(),
  mockCreateSourceControlTokenForTaskRun: vi.fn(),
  mockResolveTaskRunSourceControlProviders: vi.fn(),
}));

vi.mock('@roomote/db/server', () => ({
  db: {
    query: {
      taskRuns: {
        findFirst: mockFindFirst,
      },
    },
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
  taskRuns: {
    id: 'taskRuns.id',
  },
  and: (...args: unknown[]) => ({ _and: args }),
  eq: (col: unknown, val: unknown) => ({ _eq: [col, val] }),
}));

vi.mock('../dequeue-helpers', () => ({
  fetchResolvedRuntimeEnvVars: mockFetchResolvedRuntimeEnvVars,
  createSourceControlTokenForTaskRun: mockCreateSourceControlTokenForTaskRun,
  resolveTaskRunSourceControlProviders:
    mockResolveTaskRunSourceControlProviders,
}));

import { fetchSnapshotEnv } from '../fetch-snapshot-env';

function makeTaskRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    taskId: 'task_123',
    userId: 'user_456',
    type: 'Task',
    status: 'Processing',
    payload: {},
    ...overrides,
  };
}

function makeGitHubToken(token: string) {
  return {
    provider: 'github',
    token,
    envVar: 'GH_TOKEN',
    envVars: { GH_TOKEN: token },
    source: 'app',
    expiresAt: null,
  };
}

describe('fetchSnapshotEnv', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveTaskRunSourceControlProviders.mockResolvedValue(['github']);
  });

  it('returns envVars and source control token metadata for authenticated snapshot env requests', async () => {
    const auth: AuthTokenContext = {
      userId: 'user_456',
      tokenType: 'auth',
      version: 1,
    };

    const taskRun = makeTaskRun();
    mockFindFirst.mockResolvedValue(taskRun);
    mockFetchResolvedRuntimeEnvVars.mockResolvedValue({
      MY_SECRET: 'value123',
    });
    const token = makeGitHubToken('ghs_token_abc');
    mockCreateSourceControlTokenForTaskRun.mockResolvedValue(token);

    const result = await fetchSnapshotEnv(auth, { runId: 42 });

    expect(result).toEqual({
      envVars: { MY_SECRET: 'value123', GH_TOKEN: 'ghs_token_abc' },
      gitHubToken: 'ghs_token_abc',
      sourceControlToken: token,
      taskId: 'task_123',
    });

    expect(mockFindFirst).toHaveBeenCalledOnce();

    expect(mockFetchResolvedRuntimeEnvVars).toHaveBeenCalledWith(undefined, {
      sourceControlProvider: ['github'],
      includeSandboxOpenRouterApiKey: false,
    });

    expect(mockCreateSourceControlTokenForTaskRun).toHaveBeenCalledWith(
      taskRun,
      '[fetchSnapshotEnv]',
    );
  });

  it('returns envVars and source control token metadata for a RunTokenContext', async () => {
    const auth: RunTokenContext = {
      runId: 42,
      userId: 'user_789',
      principal: 'user',
      tokenType: 'run',
      version: 1,
    };

    const taskRun = makeTaskRun();
    mockFindFirst.mockResolvedValue(taskRun);
    mockFetchResolvedRuntimeEnvVars.mockResolvedValue({});
    const token = makeGitHubToken('ghs_job_token');
    mockCreateSourceControlTokenForTaskRun.mockResolvedValue(token);

    const result = await fetchSnapshotEnv(auth, { runId: 42 });

    expect(result).toEqual({
      envVars: { GH_TOKEN: 'ghs_job_token' },
      gitHubToken: 'ghs_job_token',
      sourceControlToken: token,
      taskId: 'task_123',
    });

    expect(mockFetchResolvedRuntimeEnvVars).toHaveBeenCalledWith(undefined, {
      sourceControlProvider: ['github'],
      includeSandboxOpenRouterApiKey: false,
    });
  });

  it('throws when the task run is not found', async () => {
    const auth: AuthTokenContext = {
      userId: 'user_456',
      tokenType: 'auth',
      version: 1,
    };

    mockFindFirst.mockResolvedValue(undefined);

    await expect(fetchSnapshotEnv(auth, { runId: 999 })).rejects.toThrow(
      '[fetchSnapshotEnv] Task run not found: 999',
    );

    expect(mockFetchResolvedRuntimeEnvVars).not.toHaveBeenCalled();
    expect(mockCreateSourceControlTokenForTaskRun).not.toHaveBeenCalled();
  });

  it('returns empty envVars when no environment variables are configured', async () => {
    const auth: AuthTokenContext = {
      userId: 'user_456',
      tokenType: 'auth',
      version: 1,
    };

    mockFindFirst.mockResolvedValue(makeTaskRun());
    mockFetchResolvedRuntimeEnvVars.mockResolvedValue({});
    mockCreateSourceControlTokenForTaskRun.mockResolvedValue(
      makeGitHubToken('ghs_token_xyz'),
    );

    const result = await fetchSnapshotEnv(auth, { runId: 42 });

    expect(result.envVars).toEqual({ GH_TOKEN: 'ghs_token_xyz' });
    expect(result.gitHubToken).toBe('ghs_token_xyz');
    expect(result.taskId).toBe('task_123');
  });

  it('derives gitHubToken from merged source-control env vars', async () => {
    const auth: AuthTokenContext = {
      userId: 'user_456',
      tokenType: 'auth',
      version: 1,
    };
    mockFindFirst.mockResolvedValue(makeTaskRun());
    mockResolveTaskRunSourceControlProviders.mockResolvedValue([
      'gitlab',
      'github',
    ]);
    mockFetchResolvedRuntimeEnvVars.mockResolvedValue({ MY_SECRET: 'value' });
    mockCreateSourceControlTokenForTaskRun.mockResolvedValue({
      provider: 'gitlab',
      token: 'glptt_primary',
      envVar: 'GITLAB_TOKEN',
      envVars: { GH_TOKEN: 'ghs_merged' },
      source: 'app',
      expiresAt: null,
    });

    const result = await fetchSnapshotEnv(auth, { runId: 42 });

    expect(result.gitHubToken).toBe('ghs_merged');
    expect(result.envVars).toEqual({
      MY_SECRET: 'value',
      GH_TOKEN: 'ghs_merged',
    });
  });

  it('throws when createSourceControlTokenForTaskRun returns null', async () => {
    const auth: AuthTokenContext = {
      userId: 'user_456',
      tokenType: 'auth',
      version: 1,
    };

    mockFindFirst.mockResolvedValue(makeTaskRun());
    mockFetchResolvedRuntimeEnvVars.mockResolvedValue({ KEY: 'val' });
    mockCreateSourceControlTokenForTaskRun.mockResolvedValue(null);

    await expect(fetchSnapshotEnv(auth, { runId: 42 })).rejects.toThrow(
      '[fetchSnapshotEnv] Failed to create source control token for task run 42',
    );
  });
});
