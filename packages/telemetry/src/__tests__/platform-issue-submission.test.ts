const mocks = vi.hoisted(() => ({
  getInstanceAnalyticsId: vi.fn(),
  appEnv: 'production',
  forceTelemetry: undefined as string | undefined,
  pingBaseUrl: undefined as string | undefined,
}));

vi.mock('@roomote/env', () => ({
  Env: {
    get APP_ENV() {
      return mocks.appEnv;
    },
    RELEASE_VERSION: 'v1.2.3',
    get ROOMOTE_FORCE_TELEMETRY() {
      return mocks.forceTelemetry;
    },
    get R_PING_BASE_URL() {
      return mocks.pingBaseUrl;
    },
  },
  isRoomoteCloudEnabled: () => false,
}));

vi.mock('@roomote/db/server', () => ({
  db: { query: { deploymentSettings: { findFirst: vi.fn() } } },
  deploymentSettings: { id: 'id' },
  eq: vi.fn(),
  getInstanceAnalyticsId: mocks.getInstanceAnalyticsId,
  getUserAnalyticsId: vi.fn(),
  taskRuns: {},
}));

import {
  canSubmitPlatformIssuesToPing,
  submitPlatformIssueToPing,
} from '../server';

describe('submitPlatformIssueToPing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.appEnv = 'production';
    mocks.forceTelemetry = undefined;
    mocks.pingBaseUrl = 'https://ping.roomote.dev';
    mocks.getInstanceAnalyticsId.mockResolvedValue('instance-123');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends the bounded report contract only after the caller invokes it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      submitPlatformIssueToPing({
        reportId: '5f55b5ee-7099-4ff2-b995-f39feb9c8eb0',
        report: {
          title: 'Worker cannot start',
          summary: 'The configured worker exits before claiming the task.',
          taskUrl: 'https://app.example.com/task/task-1',
        },
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://ping.roomote.dev/v1/platform-issues');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      reportId: '5f55b5ee-7099-4ff2-b995-f39feb9c8eb0',
      instanceId: 'instance-123',
      appVersion: 'v1.2.3',
      submittedAt: expect.any(String),
      report: {
        title: 'Worker cannot start',
        summary: 'The configured worker exits before claiming the task.',
        taskUrl: 'https://app.example.com/task/task-1',
      },
    });
  });

  it.each([
    {
      name: 'production with an endpoint',
      appEnv: 'production',
      force: undefined,
      endpoint: true,
      allowed: true,
    },
    {
      name: 'production without an endpoint',
      appEnv: 'production',
      force: undefined,
      endpoint: false,
      allowed: false,
    },
    {
      name: 'development with an endpoint',
      appEnv: 'development',
      force: undefined,
      endpoint: true,
      allowed: false,
    },
    {
      name: 'preview with an endpoint',
      appEnv: 'preview',
      force: undefined,
      endpoint: true,
      allowed: false,
    },
    {
      name: 'force-enabled development with an endpoint',
      appEnv: 'development',
      force: 'true',
      endpoint: true,
      allowed: true,
    },
  ])(
    'reports availability that matches submission for $name',
    async ({ appEnv, force, endpoint, allowed }) => {
      mocks.appEnv = appEnv;
      mocks.forceTelemetry = force;
      mocks.pingBaseUrl = endpoint ? 'https://ping.roomote.dev' : undefined;
      const info = vi
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
      vi.stubGlobal('fetch', fetchMock);

      expect(canSubmitPlatformIssuesToPing()).toBe(allowed);
      await expect(
        submitPlatformIssueToPing({
          reportId: '5f55b5ee-7099-4ff2-b995-f39feb9c8eb0',
          report: {
            title: 'Worker cannot start',
            summary: 'Details',
            taskUrl: 'https://app.example.com/task/task-1',
          },
        }),
      ).resolves.toBe(allowed);
      expect(fetchMock).toHaveBeenCalledTimes(allowed ? 1 : 0);
      info.mockRestore();
    },
  );

  it('returns false and sends nothing without a Ping endpoint', async () => {
    mocks.pingBaseUrl = undefined;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      submitPlatformIssueToPing({
        reportId: '5f55b5ee-7099-4ff2-b995-f39feb9c8eb0',
        report: {
          title: 'Worker cannot start',
          summary: 'Details',
          taskUrl: 'https://app.example.com/task/task-1',
        },
      }),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-success response', { ok: false, status: 503 }],
    ['a network failure', new TypeError('network unavailable')],
  ])('returns false for %s', async (_case, outcome) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      outcome instanceof Error
        ? vi.fn().mockRejectedValue(outcome)
        : vi.fn().mockResolvedValue(outcome),
    );

    await expect(
      submitPlatformIssueToPing({
        reportId: '5f55b5ee-7099-4ff2-b995-f39feb9c8eb0',
        report: {
          title: 'Worker cannot start',
          summary: 'Details',
          taskUrl: 'https://app.example.com/task/task-1',
        },
      }),
    ).resolves.toBe(false);
    warn.mockRestore();
  });
});
