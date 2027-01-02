import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SETUP_INTEGRATIONS } from '@roomote/types';

const mocks = vi.hoisted(() => {
  const loaders = {
    setupStatus: vi.fn(),
    integrations: vi.fn(),
    startedStarterTasks: vi.fn(),
  };
  const mutations = {
    saveSourceControlProviderChoice: vi.fn(),
    saveComputeProviderChoice: vi.fn(),
    startStarterTasks: vi.fn(),
  };
  const query = (key: string, queryFn: () => unknown) => ({
    queryKey: () => [key],
    queryOptions: (_input?: undefined, options: object = {}) => ({
      ...options,
      queryKey: [key],
      queryFn,
      retry: false,
    }),
  });
  const mutation = (mutationFn: (input: unknown) => unknown) => ({
    mutationOptions: (options: object = {}) => ({ ...options, mutationFn }),
  });
  return {
    loaders,
    mutations,
    searchParams: '',
    connectionReturnPath: undefined as string | undefined,
    configurationReturnPath: undefined as string | undefined,
    // Only what the checklist may use: any other endpoint throws.
    trpc: {
      setup: {
        skipSourceControl: mutation(() => {
          throw new Error('unexpected');
        }),
        startStarterTasks: mutation(mutations.startStarterTasks),
        startedStarterTasks: query(
          'setup.startedStarterTasks',
          loaders.startedStarterTasks,
        ),
      },
      setupNew: {
        status: query('setupNew.status', loaders.setupStatus),
        saveSourceControlProviderChoice: mutation(
          mutations.saveSourceControlProviderChoice,
        ),
        saveComputeProviderChoice: mutation(
          mutations.saveComputeProviderChoice,
        ),
        saveComputeConfig: mutation(() => {
          throw new Error('unexpected');
        }),
      },
      mcpConnections: {
        effectiveIntegrations: query('integrations', loaders.integrations),
      },
    },
  };
});

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mocks.searchParams),
}));
vi.mock('@/trpc/client', () => ({ useTRPC: () => mocks.trpc }));
vi.mock('@/components/layout/McpOAuthResultFeedback', () => ({
  McpOAuthResultFeedback: () => <div>mcp-result-feedback</div>,
}));
vi.mock('@/components/settings/McpIcon', () => ({ McpIcon: () => null }));
vi.mock('@/components/settings/Integrations', () => ({
  Integrations: ({
    configurationRequest,
  }: {
    configurationRequest: { integrationId: string } | null;
  }) => <div>configuring {configurationRequest?.integrationId ?? 'none'}</div>,
}));
vi.mock(
  '@/app/(sandbox)/sessions/[sessionId]/setup/SourceControlConnection',
  () => ({
    SourceControlConnection: ({ returnPath }: { returnPath?: string }) => {
      mocks.connectionReturnPath = returnPath;
      return <div>source-control-connection</div>;
    },
  }),
);
vi.mock(
  '@/app/(sandbox)/sessions/[sessionId]/setup/SourceControlConfiguration',
  () => ({
    SourceControlConfiguration: ({ returnPath }: { returnPath?: string }) => {
      mocks.configurationReturnPath = returnPath;
      return <div>source-control-configuration</div>;
    },
  }),
);
vi.mock('./FinishSetupButton', () => ({
  FinishSetupButton: ({ disabled }: { disabled?: boolean }) => (
    <button type="button" disabled={disabled}>
      Finish setup
    </button>
  ),
}));

import { ManualSetupChecklist } from './ManualSetupChecklist';

const SETUP_LINK_NOTE =
  'Until you finish setup, anyone with the setup link can join as an administrator.';
const REVIEW_NOTE =
  'Automatic pull request reviews stay as they are. You can change them in Automations.';

function setupStatus({
  provider = null,
  connected = false,
  repositoryCount = 0,
  sandbox = false,
  sandboxProvider = null,
  inference = true,
}: {
  provider?: string | null;
  connected?: boolean;
  repositoryCount?: number;
  sandbox?: boolean;
  sandboxProvider?: string | null;
  inference?: boolean;
} = {}) {
  return {
    sourceControlSetup: {
      connectedProvider: null,
      runtimeConfiguredProvider: null,
      selectedProvider: provider,
      preselectedProvider: 'github',
      providers: [
        { provider: 'github', label: 'GitHub', connected, repositoryCount },
        ...['gitlab', 'gitea', 'bitbucket', 'ado'].map((id) => ({
          provider: id,
          label: id,
          connected: false,
          repositoryCount: 0,
        })),
      ],
    },
    computeSetup: {
      setupSatisfied: sandbox,
      selectedProvider: sandboxProvider,
      workerImage: { hostedReady: true, runtimeSatisfied: true },
      providers: [
        {
          provider: 'docker',
          label: 'Docker',
          configSatisfied: true,
          fields: [],
        },
        {
          provider: 'modal',
          label: 'Modal',
          configSatisfied: false,
          fields: [
            {
              envVarName: 'MODAL_TOKEN_ID',
              label: 'Token ID',
              secret: true,
              category: 'credential',
              runtimeSatisfied: false,
              savedSatisfied: false,
            },
          ],
        },
      ],
    },
    modelSetup: {
      setupSatisfied: inference,
      runtimeProviderId: null,
      persistedProviderId: null,
      providers: [{ id: 'openrouter', label: 'OpenRouter' }],
    },
    setupNewState: {
      sourceControlProvider: provider,
      modelProvider: 'openrouter',
      setupSession: null,
    },
  };
}

const startGuidedState = {
  isPending: false,
  isSuccess: false,
  isError: false,
  error: null as Error | null,
  mutate: vi.fn(),
};

async function renderChecklist(
  startGuided: Partial<typeof startGuidedState> = {},
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ManualSetupChecklist
        startGuided={{ ...startGuidedState, ...startGuided } as never}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'Set up Roomote' });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

const row = (name: string) => screen.getByRole('listitem', { name });

describe('ManualSetupChecklist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = '';
    mocks.connectionReturnPath = undefined;
    mocks.configurationReturnPath = undefined;
    mocks.loaders.setupStatus.mockResolvedValue(setupStatus());
    mocks.loaders.integrations.mockResolvedValue([]);
    mocks.loaders.startedStarterTasks.mockResolvedValue([]);
    mocks.mutations.saveSourceControlProviderChoice.mockResolvedValue({});
    mocks.mutations.saveComputeProviderChoice.mockResolvedValue({});
  });

  it('lists what can be connected without anything being required', async () => {
    await renderChecklist();

    expect(
      screen.getByText(
        'Connect what you need, in any order. Select Finish setup when you are done; setup stays open until then.',
      ),
    ).toBeVisible();
    for (const [name, text] of [
      ['Source control', 'Connect the service that hosts your repositories.'],
      ['Integrations', 'Optional'],
      ['Sandbox', 'Tasks run in isolated sandboxes.'],
    ] as const) {
      expect(within(row(name)).getByText('Not set up')).toBeVisible();
      expect(within(row(name)).getByText(text)).toBeVisible();
      expect(within(row(name)).getAllByRole('heading')).toHaveLength(1);
    }
    expect(
      within(row('Sandbox')).getByText('Where should tasks run?'),
    ).toBeVisible();
    expect(
      within(row('Integrations')).getAllByRole('button', { name: /^Connect / }),
    ).toHaveLength(SETUP_INTEGRATIONS.length);
    expect(screen.queryByText('Not now')).toBeNull();
    expect(screen.queryByText(/\b(I|me|my)\b/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish setup' })).toBeEnabled();
    expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
    expect(screen.getByText(SETUP_LINK_NOTE)).toBeVisible();
    expect(screen.getByText('mcp-result-feedback')).toBeInTheDocument();
    expect(startGuidedState.mutate).not.toHaveBeenCalled();
    expect(mocks.mutations.startStarterTasks).not.toHaveBeenCalled();
  });

  it.each([
    [{ sandbox: true }, 'Connect a repository first.'],
    [{ connected: true, repositoryCount: 1 }, 'Set up a sandbox first.'],
    [
      { connected: true, repositoryCount: 1, sandbox: true, inference: false },
      'Configure an inference provider first.',
    ],
  ])('offers no starter task too early: %o', async (options, reason) => {
    mocks.loaders.setupStatus.mockResolvedValue(setupStatus(options));
    await renderChecklist();

    const starterTasks = within(row('Starter tasks'));
    expect(starterTasks.getByText('Optional')).toBeVisible();
    expect(starterTasks.getByText(reason)).toBeVisible();
    for (const checkbox of starterTasks.getAllByRole('checkbox')) {
      expect(checkbox).toBeDisabled();
    }
  });

  it('marks starter tasks as done once one has started', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ connected: true, repositoryCount: 1, sandbox: true }),
    );
    mocks.mutations.startStarterTasks.mockResolvedValue([
      { starterTaskId: 'speed-up-ci', taskId: 'task-1' },
      { starterTaskId: 'security-scan', error: 'Not started.' },
    ]);
    await renderChecklist();
    const starterTasks = within(row('Starter tasks'));
    expect(starterTasks.queryByText('Done')).toBeNull();
    mocks.loaders.startedStarterTasks.mockResolvedValue([
      { starterTaskId: 'speed-up-ci', taskId: 'task-1' },
    ]);

    fireEvent.click(
      starterTasks.getByRole('checkbox', { name: 'Speed up CI' }),
    );
    fireEvent.click(
      starterTasks.getByRole('checkbox', { name: 'Security scan' }),
    );
    fireEvent.click(
      starterTasks.getByRole('button', { name: 'Start selected tasks' }),
    );

    expect(await starterTasks.findByText('Done')).toBeVisible();
    expect(
      starterTasks.getByRole('link', { name: 'Speed up CI' }),
    ).toHaveAttribute('href', '/task/task-1');
    expect(screen.getByRole('button', { name: 'Finish setup' })).toBeEnabled();
  });

  it('still knows started starter tasks after the page was reloaded', async () => {
    mocks.loaders.startedStarterTasks.mockResolvedValue([
      { starterTaskId: 'speed-up-ci', taskId: 'task-1' },
    ]);
    await renderChecklist();

    const starterTasks = within(row('Starter tasks'));
    expect(starterTasks.getByText('Done')).toBeVisible();
    expect(
      starterTasks.getByRole('link', { name: 'Speed up CI' }),
    ).toHaveAttribute('href', '/task/task-1');
  });

  it('marks what is connected as done', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ connected: true, repositoryCount: 2, sandbox: true }),
    );
    mocks.loaders.integrations.mockResolvedValue([
      { id: 'notion', status: 'connected' },
      { id: 'sentry', status: 'not_enabled' },
    ]);
    await renderChecklist();

    for (const name of ['Source control', 'Integrations', 'Sandbox']) {
      expect(within(row(name)).getByText('Done')).toBeVisible();
      expect(within(row(name)).queryByText('Not set up')).toBeNull();
    }
    expect(within(row('Source control')).queryByRole('button')).toBeNull();
    expect(within(row('Sandbox')).queryByRole('button')).toBeNull();
    expect(within(row('Integrations')).getByText('Connected')).toBeVisible();
    expect(
      within(row('Integrations')).getByRole('button', {
        name: 'Connect Sentry',
      }),
    ).toBeVisible();
    expect(screen.getByText(REVIEW_NOTE)).toBeVisible();
    expect(screen.getByText(SETUP_LINK_NOTE)).toBeVisible();
  });

  it('needs a repository, not only an authorized provider', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ provider: 'github', connected: true }),
    );
    await renderChecklist();

    expect(within(row('Source control')).getByText('Not set up')).toBeVisible();
    expect(screen.getByText('source-control-connection')).toBeVisible();
    expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
  });

  it('notices access that is approved while the page is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // The sandbox card has its own polling, so it must not be shown here.
      mocks.loaders.setupStatus.mockResolvedValue(
        setupStatus({ sandbox: true }),
      );
      await renderChecklist();
      expect(
        within(row('Source control')).getByText('Not set up'),
      ).toBeVisible();

      mocks.loaders.setupStatus.mockResolvedValue(
        setupStatus({ sandbox: true, connected: true, repositoryCount: 1 }),
      );
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(within(row('Source control')).getByText('Done')).toBeVisible();

      const requests = mocks.loaders.setupStatus.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(mocks.loaders.setupStatus).toHaveBeenCalledTimes(requests);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['github', 'gitlab', 'gitea', 'bitbucket', 'ado'])(
    'returns from %s authorization to the checklist',
    async (provider) => {
      mocks.searchParams = 'setup=source-control';
      mocks.loaders.setupStatus.mockResolvedValue(setupStatus({ provider }));
      await renderChecklist();

      expect(mocks.connectionReturnPath).toBe(
        `/setup?setup=source-control&provider=${provider}`,
      );
    },
  );

  it('configures the chosen source-control provider in place', async () => {
    await renderChecklist();

    fireEvent.click(
      within(row('Source control')).getByRole('button', { name: /gitlab/i }),
    );

    expect(
      await screen.findByText('source-control-configuration'),
    ).toBeVisible();
    expect(
      mocks.mutations.saveSourceControlProviderChoice.mock.calls[0]?.[0],
    ).toEqual({ provider: 'gitlab' });
    expect(mocks.configurationReturnPath).toBe(
      '/setup?setup=source-control&provider=gitlab',
    );
  });

  it('lets the administrator choose another source-control provider', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ provider: 'gitlab' }),
    );
    await renderChecklist();
    const sourceControl = within(row('Source control'));
    expect(
      sourceControl.getByRole('button', { name: /^Configure/ }),
    ).toBeVisible();

    fireEvent.click(sourceControl.getByRole('button', { name: 'Back' }));

    expect(sourceControl.getByRole('button', { name: 'GitHub' })).toBeVisible();
  });

  it('lets the administrator choose another sandbox provider', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ sandboxProvider: 'modal' }),
    );
    await renderChecklist();
    const sandbox = within(row('Sandbox'));
    expect(sandbox.getByText('Not set up')).toBeVisible();
    expect(sandbox.getByText('Create a Modal account.')).toBeVisible();
    expect(sandbox.getAllByRole('heading')).toHaveLength(1);

    fireEvent.click(sandbox.getByRole('button', { name: 'Back' }));
    expect(sandbox.getByText('Where should tasks run?')).toBeVisible();
    expect(sandbox.queryByText('Create a Modal account.')).toBeNull();

    // Choosing the saved provider again leads back to its configuration.
    fireEvent.click(sandbox.getByRole('button', { name: 'Modal' }));
    expect(await sandbox.findByText('Create a Modal account.')).toBeVisible();

    fireEvent.click(sandbox.getByRole('button', { name: 'Back' }));
    fireEvent.click(sandbox.getByRole('button', { name: 'Docker' }));
    expect(
      await sandbox.findByText('Docker does not need any account credentials.'),
    ).toBeVisible();
    expect(
      mocks.mutations.saveComputeProviderChoice.mock.calls.map(
        ([input]) => input,
      ),
    ).toEqual([{ provider: 'modal' }, { provider: 'docker' }]);
  });

  it('configures an integration in place', async () => {
    await renderChecklist();

    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }));
    expect(screen.getByText('configuring notion')).toBeVisible();
  });

  it('offers no integrations when the operator turned them off', async () => {
    mocks.loaders.integrations.mockResolvedValue([
      { id: 'notion', status: 'unavailable' },
    ]);
    await renderChecklist();

    expect(screen.queryByRole('button', { name: /^Connect / })).toBeNull();
    expect(within(row('Integrations')).getByText('Optional')).toBeVisible();
  });

  it('claims nothing about integrations that could not be loaded', async () => {
    mocks.loaders.integrations.mockRejectedValue(new Error('unavailable'));
    await renderChecklist();

    expect(within(row('Integrations')).queryByText('Not set up')).toBeNull();
    expect(within(row('Integrations')).queryByText('Done')).toBeNull();
  });

  it('starts guided setup only when it is selected', async () => {
    await renderChecklist();
    expect(screen.getByText('This uses OpenRouter.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Use guided setup' }));
    await waitFor(() => expect(startGuidedState.mutate).toHaveBeenCalledOnce());
  });

  it('does not offer to finish while guided setup is starting', async () => {
    await renderChecklist({ isPending: true });
    expect(screen.getByRole('button', { name: 'Finish setup' })).toBeDisabled();
  });

  it('explains a failed guided start', async () => {
    await renderChecklist({
      isError: true,
      error: new Error('The session is unavailable.'),
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      'The setup conversation could not be started.',
    );
    expect(alert).toHaveTextContent('The session is unavailable.');
    expect(
      screen.getByRole('button', { name: 'Use guided setup' }),
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Finish setup' })).toBeEnabled();
  });

  it('points to the model settings when inference is not usable', async () => {
    mocks.loaders.setupStatus.mockResolvedValue(
      setupStatus({ inference: false }),
    );
    await renderChecklist();

    expect(
      screen.queryByRole('button', { name: 'Use guided setup' }),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Settings > Models' }),
    ).toHaveAttribute('href', '/settings/models');
    expect(screen.getByRole('button', { name: 'Finish setup' })).toBeEnabled();
  });
});
