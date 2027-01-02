import { fireEvent, render, screen } from '@testing-library/react';

import type {
  SetupSourceControlStatus,
  SourceControlProvider,
} from '@roomote/types';

import { buildManualSetupSourceControlReturnTarget } from '@/lib/server/source-control-oauth-redirect';

import {
  SetupSessionSourceControlCard,
  SetupSessionSourceControlCardBody,
} from './SetupSourceControlCard';

const mocks = vi.hoisted(() => ({
  invalidate: vi.fn(),
  skip: vi.fn(),
  toastError: vi.fn(),
  skipFails: false,
  searchParams: '',
  connectionProps: [] as Array<{
    onContinue: () => void;
    onRemoveSyncMarker?: () => void;
    onBack?: () => void;
    returnPath?: string;
    sourceControlSetup: SetupSourceControlStatus;
  }>,
  configurationReturnPath: undefined as string | undefined,
  status: {
    setupNewState: {
      sourceControlProvider: null as 'github' | null,
      setupSession: {
        sourceControlSkippedAt: null as string | null,
      },
    },
    sourceControlSetup: {
      connectedProvider: null as 'github' | null,
      runtimeConfiguredProvider: null,
      preselectedProvider: 'github' as const,
      providers: [
        {
          provider: 'github' as const,
          label: 'GitHub',
          connected: false,
          repositoryCount: 0,
        },
      ],
    },
  },
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mocks.searchParams),
}));

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));

vi.mock('@/trpc/client', () => {
  const trpc = {
    setup: {
      skipSourceControl: {
        mutationOptions: (options: object) => ({ ...options, kind: 'skip' }),
      },
    },
    setupNew: {
      status: {
        queryKey: () => ['setup-status'],
        queryOptions: () => ({ query: 'status' }),
      },
      saveSourceControlProviderChoice: {
        mutationOptions: (options: object) => ({ ...options, kind: 'save' }),
      },
    },
  };
  return { useTRPC: () => trpc };
});

const queryClient = vi.hoisted(() => ({
  invalidateQueries: (...args: unknown[]) => mocks.invalidate(...args),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mocks.status }),
  useQueryClient: () => queryClient,
  useMutation: (options: {
    kind: string;
    onSuccess?: (result?: unknown, input?: unknown) => void;
    onError?: (error: Error) => void;
  }) => ({
    isPending: false,
    mutate: (input: unknown) => {
      if (options.kind !== 'skip') {
        options.onSuccess?.({}, input);
        return;
      }
      mocks.skip(input);
      if (mocks.skipFails) options.onError?.(new Error('Could not skip'));
      else options.onSuccess?.();
    },
  }),
}));

vi.mock('./SourceControlProviderPicker', () => ({
  SourceControlProviderPicker: ({
    onContinue,
  }: {
    onContinue: (provider: SourceControlProvider) => void;
  }) => (
    <div>
      Provider stage
      <button type="button" onClick={() => onContinue('gitlab')}>
        Pick GitLab
      </button>
      <button type="button" onClick={() => onContinue('github')}>
        Pick GitHub
      </button>
    </div>
  ),
}));
vi.mock('./SourceControlConfiguration', () => ({
  SourceControlConfiguration: ({ returnPath }: { returnPath?: string }) => {
    mocks.configurationReturnPath = returnPath;
    return <div>Configuration stage</div>;
  },
}));
vi.mock('./SourceControlConnection', () => ({
  SourceControlConnection: (props: (typeof mocks.connectionProps)[number]) => {
    mocks.connectionProps.push(props);
    return (
      <div>
        Connection stage
        <button type="button" onClick={props.onBack}>
          Back from connection
        </button>
      </div>
    );
  },
}));

describe('SetupSessionSourceControlCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.skipFails = false;
    mocks.searchParams = '';
    mocks.connectionProps = [];
    mocks.configurationReturnPath = undefined;
    mocks.status.setupNewState.sourceControlProvider = null;
    mocks.status.setupNewState.setupSession.sourceControlSkippedAt = null;
    mocks.status.sourceControlSetup.connectedProvider = null;
    mocks.status.sourceControlSetup.providers[0]!.connected = false;
    mocks.status.sourceControlSetup.providers[0]!.repositoryCount = 0;
  });

  it.each([
    ['provider', null, false],
    ['configuration', 'github', false],
    ['connection', 'github', true],
  ] as const)(
    'offers Not now during the %s stage',
    (_stage, provider, connected) => {
      mocks.status.setupNewState.sourceControlProvider = provider;
      mocks.status.sourceControlSetup.connectedProvider = connected
        ? 'github'
        : null;
      mocks.status.sourceControlSetup.providers[0]!.connected = connected;

      render(<SetupSessionSourceControlCard sessionId="session-1" />);

      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(mocks.skip).toHaveBeenCalledWith({ sessionId: 'session-1' });
    },
  );

  it('hides after the durable source-control decline is loaded', () => {
    mocks.status.setupNewState.setupSession.sourceControlSkippedAt =
      '2026-01-01T00:00:00.000Z';

    render(<SetupSessionSourceControlCard sessionId="session-1" />);

    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });

  it('keeps the card visible and reports mutation errors', () => {
    mocks.skipFails = true;
    render(<SetupSessionSourceControlCard sessionId="session-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(mocks.toastError).toHaveBeenCalledWith('Could not skip');
    expect(screen.getByRole('button', { name: 'Not now' })).toBeVisible();
  });

  it.each([
    [
      null,
      '',
      'Connect source control',
      'Connect the service that hosts your repositories so I can work on your code.',
    ],
    [
      'github',
      '',
      'Set up GitHub',
      'Add the GitHub app credentials. The detailed setup opens in a separate dialog.',
    ],
    [
      'github',
      'setup=source-control',
      'Authorize GitHub',
      'Give me access to GitHub and sync the repositories I can work with.',
    ],
  ] as const)(
    'speaks as the conversation with provider %s and query "%s"',
    (provider, searchParams, title, intro) => {
      mocks.status.setupNewState.sourceControlProvider = provider;
      mocks.searchParams = searchParams;

      render(<SetupSessionSourceControlCard sessionId="session-1" />);

      expect(screen.getByRole('heading', { name: title })).toBeVisible();
      expect(screen.getByText(intro)).toBeVisible();
    },
  );

  it('returns to the setup session by default', () => {
    mocks.searchParams = 'setup=source-control';

    render(<SetupSessionSourceControlCard sessionId="session-1" />);

    expect(mocks.connectionProps.at(-1)?.returnPath).toBe(
      '/sessions/session-1?setup=source-control&provider=github',
    );
  });
});

const PROVIDERS = [
  ['github', 'GitHub'],
  ['gitlab', 'GitLab'],
  ['gitea', 'Gitea'],
  ['bitbucket', 'Bitbucket Cloud'],
  ['ado', 'Azure DevOps'],
] as const;

const checklistSourceControlSetup = {
  connectedProvider: null,
  runtimeConfiguredProvider: null,
  preselectedProvider: 'github',
  providers: PROVIDERS.map(([provider, label]) => ({
    provider,
    label,
    connected: false,
    repositoryCount: 0,
  })),
} as unknown as SetupSourceControlStatus;

function renderChecklistCard(
  provider: SourceControlProvider | null,
  onDismiss?: () => void,
) {
  return render(
    <SetupSessionSourceControlCardBody
      sourceControlSetup={checklistSourceControlSetup}
      explicitlySelectedProvider={provider}
      buildReturnPath={(selected) =>
        buildManualSetupSourceControlReturnTarget({ provider: selected })
      }
      onDismiss={onDismiss}
      presentation="checklist"
    />,
  );
}

describe('SetupSessionSourceControlCardBody outside a session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = '';
    mocks.connectionProps = [];
    mocks.configurationReturnPath = undefined;
  });

  it.each([
    [null, '', 'Connect the service that hosts your repositories.'],
    ['gitlab', '', 'Add the GitLab app credentials.'],
    [
      'gitlab',
      'setup=source-control',
      'Authorize GitLab and choose which repositories Roomote can use.',
    ],
  ] as const)(
    'uses neutral copy without a card title (provider %s, query "%s")',
    (provider, searchParams, intro) => {
      mocks.searchParams = searchParams;

      renderChecklistCard(provider);

      expect(screen.getByText(intro)).toBeVisible();
      expect(screen.queryByRole('heading')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    },
  );

  it('offers Not now when the caller handles it', () => {
    const onDismiss = vi.fn();
    renderChecklistCard(null, onDismiss);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(mocks.skip).not.toHaveBeenCalled();
  });

  it.each(PROVIDERS)('returns %s authorization to /setup', (provider) => {
    mocks.searchParams = 'setup=source-control';

    renderChecklistCard(provider);

    expect(mocks.connectionProps.at(-1)?.returnPath).toBe(
      `/setup?setup=source-control&provider=${provider}`,
    );
  });

  it('builds the return path for a provider picked inside the card', async () => {
    renderChecklistCard(null);

    fireEvent.click(screen.getByRole('button', { name: 'Pick GitLab' }));

    expect(await screen.findByText('Configuration stage')).toBeVisible();
    expect(mocks.configurationReturnPath).toBe(
      '/setup?setup=source-control&provider=gitlab',
    );
  });

  it('removes only the sync marker and keeps connection callbacks stable', () => {
    mocks.searchParams = 'setup=source-control';
    // The client test setup replaces window.location with a static object.
    const originalLocation = window.location;
    const setLocation = (url: string | URL) =>
      Object.defineProperty(window, 'location', {
        configurable: true,
        writable: true,
        value: new URL(url, 'http://localhost:3000'),
      });
    setLocation(
      '/setup?setup=source-control&provider=gitlab&gitlab=connected&sync=1#source',
    );
    const replaceState = vi
      .spyOn(window.history, 'replaceState')
      .mockImplementation((_state, _unused, url) => setLocation(url!));
    const { rerender } = renderChecklistCard('gitlab');
    const first = mocks.connectionProps.at(-1)!;

    first.onRemoveSyncMarker?.();
    first.onRemoveSyncMarker?.();

    expect(replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      '',
      '/setup?setup=source-control&provider=gitlab&gitlab=connected#source',
    );
    replaceState.mockRestore();
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });

    rerender(
      <SetupSessionSourceControlCardBody
        sourceControlSetup={checklistSourceControlSetup}
        explicitlySelectedProvider="gitlab"
        buildReturnPath={() => '/setup'}
        presentation="checklist"
      />,
    );
    const next = mocks.connectionProps.at(-1)!;
    expect(next).not.toBe(first);
    expect(next.onContinue).toBe(first.onContinue);
    expect(next.onRemoveSyncMarker).toBe(first.onRemoveSyncMarker);

    next.onContinue();
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith({
      queryKey: ['setup-status'],
    });
  });
});

describe('SetupSessionSourceControlCardBody without a named provider', () => {
  it('returns to the saved provider when the environment configures another', () => {
    mocks.searchParams = 'setup=source-control';
    mocks.connectionProps = [];

    render(
      <SetupSessionSourceControlCardBody
        sourceControlSetup={{
          ...checklistSourceControlSetup,
          selectedProvider: 'ado',
          runtimeConfiguredProvider: 'github',
        }}
        explicitlySelectedProvider={null}
        sessionId="session-1"
      />,
    );

    expect(
      screen.getByRole('heading', { name: 'Authorize Azure DevOps' }),
    ).toBeVisible();
    const connection = mocks.connectionProps.at(-1);
    expect(connection?.sourceControlSetup.selectedProvider).toBe('ado');
    expect(connection?.returnPath).toBe(
      '/sessions/session-1?setup=source-control&provider=ado',
    );
  });
});

describe.each(['conversation', 'checklist'] as const)(
  'GitHub App credentials in the %s presentation',
  (presentation) => {
    const configuredAppButton = { name: 'Use the configured GitHub App' };

    function renderCard({
      explicitlySelectedProvider = null,
      preferredProvider,
      selectedProvider = explicitlySelectedProvider,
      configured = true,
      runtimeFields = [],
    }: {
      explicitlySelectedProvider?: SourceControlProvider | null;
      preferredProvider?: SourceControlProvider;
      selectedProvider?: SourceControlProvider | null;
      configured?: boolean;
      runtimeFields?: string[];
    }) {
      return render(
        <SetupSessionSourceControlCardBody
          sourceControlSetup={{
            ...checklistSourceControlSetup,
            selectedProvider,
            providers: checklistSourceControlSetup.providers.map((status) => ({
              ...status,
              configStepSatisfied: configured,
              fields: ['R_GITHUB_APP_SLUG', 'R_GITHUB_APP_ID'].map(
                (envVarName) => ({
                  envVarName,
                  runtimeSatisfied: runtimeFields.includes(envVarName),
                }),
              ) as SetupSourceControlStatus['providers'][number]['fields'],
            })),
          }}
          explicitlySelectedProvider={explicitlySelectedProvider}
          preferredProvider={preferredProvider}
          buildReturnPath={() => '/setup'}
          presentation={presentation}
        />,
      );
    }

    beforeEach(() => {
      vi.clearAllMocks();
      mocks.searchParams = '';
      mocks.connectionProps = [];
    });

    it('connects the configured app on load and again after Back', () => {
      renderCard({ explicitlySelectedProvider: 'github' });

      fireEvent.click(screen.getByRole('button', configuredAppButton));
      expect(screen.getByText('Connection stage')).toBeVisible();

      fireEvent.click(
        screen.getByRole('button', { name: 'Back from connection' }),
      );
      expect(screen.queryByText('Connection stage')).toBeNull();

      fireEvent.click(screen.getByRole('button', configuredAppButton));
      expect(screen.getByText('Connection stage')).toBeVisible();
    });

    it('offers the configured app after GitHub is picked', async () => {
      renderCard({});

      fireEvent.click(screen.getByRole('button', { name: 'Pick GitHub' }));

      const button = await screen.findByRole('button', configuredAppButton);
      expect(screen.queryByText('Configuration stage')).toBeNull();
      fireEvent.click(button);
      expect(screen.getByText('Connection stage')).toBeVisible();
    });

    it('connects GitHub when another provider is the saved choice', () => {
      renderCard({ preferredProvider: 'github', selectedProvider: 'gitlab' });

      fireEvent.click(screen.getByRole('button', configuredAppButton));

      expect(
        mocks.connectionProps.at(-1)?.sourceControlSetup.selectedProvider,
      ).toBe('github');
    });

    it('connects GitHub after returning while another provider is saved', () => {
      mocks.searchParams = 'setup=source-control';

      renderCard({ preferredProvider: 'github', selectedProvider: 'gitlab' });

      expect(
        mocks.connectionProps.at(-1)?.sourceControlSetup.selectedProvider,
      ).toBe('github');
    });

    it.each([
      ['every value', ['R_GITHUB_APP_SLUG', 'R_GITHUB_APP_ID']],
      ['one value', ['R_GITHUB_APP_ID']],
    ])(
      'does not offer a replacement when the environment sets %s',
      (_label, runtimeFields) => {
        renderCard({ explicitlySelectedProvider: 'github', runtimeFields });

        expect(
          screen.getByText(/change those variables to use another app/),
        ).toBeVisible();
        expect(
          screen.queryByRole('button', { name: 'Configure GitHub' }),
        ).toBeNull();
        fireEvent.click(screen.getByRole('button', configuredAppButton));
        expect(screen.getByText('Connection stage')).toBeVisible();
      },
    );

    it('still allows the saved credentials to be replaced', () => {
      renderCard({ explicitlySelectedProvider: 'github' });

      expect(
        screen.getByText(/configure GitHub again to replace it/),
      ).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Configure GitHub' }));

      expect(screen.getByText('Configuration stage')).toBeVisible();
    });

    it.each([
      ['github', false],
      ['gitlab', true],
    ] as const)(
      'offers only configuration for %s (configured: %s)',
      (provider, configured) => {
        renderCard({ explicitlySelectedProvider: provider, configured });

        expect(screen.queryByRole('button', configuredAppButton)).toBeNull();
        expect(
          screen.getByRole('button', { name: /^Configure Git/ }),
        ).toBeVisible();
      },
    );

    it('opens the configuration dialog when unconfigured GitHub is picked', async () => {
      renderCard({ configured: false });

      fireEvent.click(screen.getByRole('button', { name: 'Pick GitHub' }));

      expect(await screen.findByText('Configuration stage')).toBeVisible();
    });
  },
);
