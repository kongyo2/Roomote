import { useSyncExternalStore } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const navigate = (path: string) => {
    if (!path.startsWith('/setup')) return;
    window.history.replaceState({}, '', path);
    for (const listener of [...listeners]) listener();
  };
  const loaders = {
    setupStatus: vi.fn(),
    sessionStatus: vi.fn(),
    flowStatus: vi.fn(),
  };
  const mutations = {
    startGuided: vi.fn(),
    chooseManual: vi.fn(),
    trackWelcomeSeen: vi.fn(),
  };
  const query = (key: string, queryFn: () => unknown) => ({
    queryKey: () => [key],
    queryOptions: (_input: undefined, options: object) => ({
      ...options,
      queryKey: [key],
      queryFn,
      retry: false,
    }),
  });
  const mutation = (mutationFn: () => unknown) => ({
    mutationOptions: (options: object = {}) => ({ ...options, mutationFn }),
  });
  return {
    listeners,
    loaders,
    mutations,
    router: {
      replace: vi.fn(navigate),
      push: vi.fn(navigate),
      refresh: vi.fn(),
    },
    trpc: {
      setup: {
        status: query('setup.status', loaders.setupStatus),
        sessionStatus: query('setup.sessionStatus', loaders.sessionStatus),
        startGuided: mutation(mutations.startGuided),
        chooseManual: mutation(mutations.chooseManual),
      },
      setupNew: {
        status: query('setupNew.status', loaders.flowStatus),
        trackWelcomeSeen: mutation(mutations.trackWelcomeSeen),
      },
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => {
    const search = useSyncExternalStore(
      (listener) => {
        mocks.listeners.add(listener);
        return () => mocks.listeners.delete(listener);
      },
      () => window.location.search,
    );
    return new URLSearchParams(search);
  },
}));
vi.mock('@/hooks/useUser', () => ({
  useUser: () => ({
    authStatus: 'signed-in',
    isSignedIn: true,
    user: { isAdmin: true },
  }),
}));
vi.mock('@/trpc/client', () => ({ useTRPC: () => mocks.trpc }));
vi.mock('./SetupBootstrapFlow', () => ({
  LoadingSetupFlow: () => <div>loading-setup</div>,
  stepTransitionVariants: {},
}));
vi.mock('./StepWelcome', () => ({
  StepWelcome: () => <div>step-welcome</div>,
}));
vi.mock('./StepConfigureInference', () => ({
  StepConfigureInference: () => <div>step-configure-inference</div>,
}));
vi.mock('./StepInferenceProvider', () => ({
  StepInferenceProvider: ({
    openRouterOauthErrorReason,
  }: {
    openRouterOauthErrorReason: string | null;
  }) => <div>step-inference-provider {openRouterOauthErrorReason}</div>,
}));
vi.mock('./FinishSetupButton', () => ({
  FinishSetupButton: () => <button type="button">Finish setup</button>,
}));

import { SetupSignedInFlow } from './SetupSignedInFlow';

const COMPLETED_AT = '2026-09-04T12:02:14.782Z';
const QUESTION = 'How do you want to set up Roomote?';

function flowStatus({
  satisfied = false,
  modelProvider = null,
  setupCompletedAt = null,
  runtimeProviderId = null,
}: {
  satisfied?: boolean;
  modelProvider?: string | null;
  setupCompletedAt?: string | null;
  runtimeProviderId?: string | null;
} = {}) {
  return {
    setupCompletedAt,
    authSetup: { setupSatisfiedByRuntimeEnv: false },
    modelSetup: {
      setupSatisfied: satisfied,
      setupSatisfiedByRuntimeEnv: satisfied && runtimeProviderId !== null,
      runtimeRoomoteModelSatisfied: runtimeProviderId !== null,
      runtimeProviderId,
      persistedRoomoteModel: null,
      persistedProviderId: null,
      providers: [
        { id: 'openrouter', label: 'OpenRouter' },
        { id: 'anthropic', label: 'Anthropic' },
      ],
    },
    setupNewState: { authProvider: null, modelProvider },
  };
}

function sessionStatus(mode: string, sessionId: string | null = null) {
  return {
    mode,
    sessionId,
    ready: sessionId !== null,
    completed: mode === 'completed',
    rail: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function renderFlow(cached?: unknown) {
  const queryClient = new QueryClient();
  if (cached) queryClient.setQueryData(['setup.sessionStatus'], cached);
  render(
    <QueryClientProvider client={queryClient}>
      <SetupSignedInFlow />
    </QueryClientProvider>,
  );
  return queryClient;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

function expectNothingStarted() {
  for (const mutation of Object.values(mocks.mutations)) {
    expect(mutation).not.toHaveBeenCalled();
  }
}

describe('SetupSignedInFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    // The client test setup replaces window.location with a plain object.
    vi.spyOn(window.history, 'replaceState').mockImplementation(
      (_state, _unused, url) => {
        window.location.search = new URL(
          String(url),
          'http://localhost:3000',
        ).search;
      },
    );
    window.history.replaceState({}, '', '/setup');
    mocks.loaders.setupStatus.mockResolvedValue({ setupCompletedAt: null });
    mocks.loaders.sessionStatus.mockResolvedValue(sessionStatus('choice'));
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus());
    mocks.mutations.startGuided.mockResolvedValue({
      sessionId: 'session-1',
      created: true,
    });
  });

  it('configures inference first', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(
      flowStatus({ modelProvider: 'openrouter' }),
    );
    renderFlow();

    expect(
      await screen.findByText('step-inference-provider'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(window.location.search).toBe(
        '?step=env-vars&modelProvider=openrouter',
      ),
    );
    expect(screen.queryByText(QUESTION)).toBeNull();
  });

  it('passes an OpenRouter error to the inference step', async () => {
    window.history.replaceState(
      {},
      '',
      '/setup?step=env-vars&openrouter=error&reason=access_denied',
    );
    mocks.loaders.flowStatus.mockResolvedValue(
      flowStatus({ modelProvider: 'openrouter' }),
    );
    renderFlow();

    expect(
      await screen.findByText('step-inference-provider access_denied'),
    ).toBeInTheDocument();
  });

  it.each([
    [
      'the saved provider',
      flowStatus({ satisfied: true, modelProvider: 'openrouter' }),
      'OpenRouter',
    ],
    [
      'the provider of a deployment-wide model',
      flowStatus({
        satisfied: true,
        modelProvider: 'openrouter',
        runtimeProviderId: 'anthropic',
      }),
      'Anthropic',
    ],
    [
      'an unknown provider',
      flowStatus({ satisfied: true, runtimeProviderId: 'custom' }),
      'your configured provider',
    ],
  ])(
    'asks how to continue with %s and starts nothing',
    async (_name, status, label) => {
      mocks.loaders.flowStatus.mockResolvedValue(status);
      renderFlow();

      expect(
        await screen.findByRole('heading', { name: QUESTION }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /^Guided setup/ }),
      ).toHaveTextContent(
        `Roomote helps you connect everything in a conversation. It uses ${label} and starts right away.`,
      );
      expect(
        screen.getByRole('button', { name: 'Finish setup' }),
      ).toBeInTheDocument();
      await settle();
      expectNothingStarted();
      expect(mocks.router.replace).not.toHaveBeenCalled();
    },
  );

  it('starts guided setup once and opens its session', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    const started = deferred<{ sessionId: string; created: boolean }>();
    mocks.mutations.startGuided.mockReturnValue(started.promise);
    renderFlow();

    fireEvent.click(
      await screen.findByRole('button', { name: /^Guided setup/ }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^Guided setup/ }),
      ).toBeDisabled(),
    );
    await act(async () =>
      started.resolve({ sessionId: 'session-1', created: true }),
    );
    await settle();

    expect(mocks.mutations.startGuided).toHaveBeenCalledOnce();
    expect(mocks.router.replace).toHaveBeenCalledExactlyOnceWith(
      '/sessions/session-1',
    );
  });

  it('explains a failed start and lets the administrator try again', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    mocks.mutations.startGuided.mockRejectedValueOnce(
      new Error('The session is unavailable.'),
    );
    renderFlow();

    fireEvent.click(
      await screen.findByRole('button', { name: /^Guided setup/ }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'The setup conversation could not be started.',
    );
    expect(alert).toHaveTextContent('The session is unavailable.');
    expect(
      screen.getByRole('button', { name: 'Finish setup' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Guided setup/ }));
    await waitFor(() =>
      expect(mocks.router.replace).toHaveBeenCalledWith('/sessions/session-1'),
    );
  });

  it('goes Home when a failed start finds setup completed elsewhere', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    mocks.mutations.startGuided.mockRejectedValueOnce(
      new Error('Setup is already complete.'),
    );
    renderFlow();
    const guided = await screen.findByRole('button', { name: /^Guided setup/ });
    mocks.loaders.sessionStatus.mockResolvedValue(sessionStatus('completed'));

    fireEvent.click(guided);

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
  });

  it.each([true, false])(
    'returns to the guided session without starting anything (inference usable: %s)',
    async (satisfied) => {
      mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied }));
      mocks.loaders.sessionStatus.mockResolvedValue(
        sessionStatus('guided', 'session-2'),
      );
      renderFlow();

      await waitFor(() =>
        expect(mocks.router.replace).toHaveBeenCalledExactlyOnceWith(
          '/sessions/session-2',
        ),
      );
      expect(screen.getByText('loading-setup')).toBeInTheDocument();
      expectNothingStarted();
    },
  );

  it('asks again after the cached setup session was deleted', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    const current = deferred<unknown>();
    mocks.loaders.sessionStatus.mockReturnValue(current.promise);
    renderFlow(sessionStatus('guided', 'deleted-session'));

    await settle();
    expect(screen.getByText('loading-setup')).toBeInTheDocument();
    expect(mocks.router.replace).not.toHaveBeenCalled();

    await act(async () => current.resolve(sessionStatus('choice')));
    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expectNothingStarted();
  });

  it('offers another attempt when setup progress cannot be loaded', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    mocks.loaders.sessionStatus.mockRejectedValueOnce(new Error('unavailable'));
    renderFlow();

    expect(
      await screen.findByText('Setup progress could not be loaded.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Finish setup' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
  });

  it('holds the spinner until the completion check resolves', async () => {
    mocks.loaders.setupStatus.mockReturnValue(new Promise(() => {}));
    renderFlow();

    await settle();
    expect(screen.getByText('loading-setup')).toBeInTheDocument();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ['', flowStatus({ satisfied: true, setupCompletedAt: COMPLETED_AT })],
    // The flow status can predate completion.
    [' with a stale flow status', flowStatus({ modelProvider: 'chatgpt' })],
  ])('goes Home once setup is complete%s', async (_name, status) => {
    window.history.replaceState({}, '', '/setup?token=setup-token');
    mocks.loaders.setupStatus.mockResolvedValue({
      setupCompletedAt: COMPLETED_AT,
    });
    mocks.loaders.flowStatus.mockResolvedValue(status);
    mocks.loaders.sessionStatus.mockResolvedValue(sessionStatus('completed'));
    renderFlow();

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
    await settle();
    expect(screen.getByText('loading-setup')).toBeInTheDocument();
    expect(
      mocks.router.replace.mock.calls.every(([path]) => path === '/'),
    ).toBe(true);
    expectNothingStarted();
  });

  it('refreshes the completion check when only the session status knows setup is complete', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(flowStatus({ satisfied: true }));
    mocks.loaders.sessionStatus.mockResolvedValue(sessionStatus('completed'));
    renderFlow();

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
    await waitFor(() =>
      expect(mocks.loaders.setupStatus).toHaveBeenCalledTimes(2),
    );
    expectNothingStarted();
  });

  it.each([
    ['step=env-vars&modelProvider=openrouter', ''],
    ['step=welcome', ''],
    ['step=env-vars&openrouter=error&reason=access_denied', ''],
    [
      'step=source-control-connect&provider=github&sync=1',
      '?step=source-control-connect&provider=github&sync=1',
    ],
    [
      'setup=source-control&provider=gitlab&gitlab=error&reason=denied&modelProvider=openrouter',
      '?setup=source-control&provider=gitlab&gitlab=error&reason=denied',
    ],
    ['mcp=error&service=linear', '?mcp=error&service=linear'],
  ])('turns ?%s into "%s" before asking', async (query, expected) => {
    window.history.replaceState({}, '', `/setup?${query}`);
    mocks.loaders.flowStatus.mockResolvedValue(
      flowStatus({ satisfied: true, modelProvider: 'openrouter' }),
    );
    renderFlow();

    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    await settle();
    expect(window.location.search).toBe(expected);
    expect(mocks.router.replace).toHaveBeenCalledTimes(
      `?${query}` === expected ? 0 : 1,
    );
  });

  it('asks as soon as the provider is saved', async () => {
    mocks.loaders.flowStatus.mockResolvedValue(
      flowStatus({ modelProvider: 'openrouter' }),
    );
    const queryClient = renderFlow();
    await screen.findByText('step-inference-provider');

    mocks.loaders.flowStatus.mockResolvedValue(
      flowStatus({ satisfied: true, modelProvider: 'openrouter' }),
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ['setupNew.status'] }),
    );

    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    expect(window.location.search).toBe('');
    expectNothingStarted();

    // The step that saved the provider can still move on afterwards.
    act(() => mocks.router.push('/setup?step=env-vars'));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.getByText(QUESTION)).toBeInTheDocument();
  });
});
