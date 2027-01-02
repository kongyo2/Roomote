import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const loadSessionStatus = vi.fn();
  const startGuided = vi.fn();
  const query = (key: string, queryFn: () => unknown) => ({
    queryKey: () => [key],
    queryOptions: (_input: undefined, options: object) => ({
      ...options,
      queryKey: [key],
      queryFn,
    }),
  });
  return {
    loadSessionStatus,
    startGuided,
    router: { replace: vi.fn() },
    trpc: {
      onboarding: {
        status: query('onboarding.status', async () => ({
          onboardingCompletedAt: null,
        })),
      },
      setup: {
        status: query('setup.status', async () => ({ setupCompletedAt: null })),
        sessionStatus: query('setup.sessionStatus', loadSessionStatus),
        startGuided: {
          mutationOptions: (options: object) => ({
            ...options,
            mutationFn: startGuided,
          }),
        },
      },
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  usePathname: () => '/sessions/session-1',
}));
vi.mock('@/trpc/client', () => ({ useTRPC: () => mocks.trpc }));
vi.mock('@/hooks/useUser', () => ({
  useUser: () => ({
    authStatus: 'signed-in',
    isSignedIn: true,
    user: { isAdmin: true },
  }),
}));
vi.mock('@/hooks/useSignInRedirect', () => ({ useRedirectToSignIn: vi.fn() }));
vi.mock('@/hooks/useSessionNavigationState', () => ({
  SessionNavigationStateProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => children,
}));
vi.mock('@/components/layout', () => ({
  NavbarHeader: () => null,
  SideNav: () => null,
  Logo: () => null,
}));

import { SandboxShell } from '@/app/(sandbox)/SandboxShell';

import { useStartGuidedSetup } from './useStartGuidedSetup';

const SESSION_STATUS_KEY = ['setup.sessionStatus'];
const choice = {
  mode: 'choice',
  sessionId: null,
  ready: false,
  completed: false,
  rail: ['inference'],
};
const guided = {
  ...choice,
  mode: 'guided',
  sessionId: 'session-1',
  ready: true,
};

function StartButton() {
  const startGuided = useStartGuidedSetup();
  return (
    <button type="button" onClick={() => startGuided.mutate()}>
      Start
    </button>
  );
}

function renderStart(cached?: object) {
  const queryClient = new QueryClient();
  if (cached) queryClient.setQueryData(SESSION_STATUS_KEY, cached);
  const view = render(<StartButton />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { queryClient, ...view };
}

describe('useStartGuidedSetup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.startGuided.mockResolvedValue({
      sessionId: 'session-1',
      created: true,
    });
    mocks.loadSessionStatus.mockResolvedValue(guided);
  });

  it('caches the guided status before it opens the session', async () => {
    const { queryClient } = renderStart(choice);
    let cachedOnNavigation: unknown;
    mocks.router.replace.mockImplementationOnce(() => {
      cachedOnNavigation = queryClient.getQueryData(SESSION_STATUS_KEY);
    });

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() =>
      expect(mocks.router.replace).toHaveBeenCalledExactlyOnceWith(
        '/sessions/session-1',
      ),
    );
    expect(cachedOnNavigation).toEqual(guided);
  });

  it('caches nothing when no status is known', async () => {
    const { queryClient } = renderStart();

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
    expect(queryClient.getQueryData(SESSION_STATUS_KEY)).toBeUndefined();
  });

  it.each([false, true])(
    'is not sent back by the session layout (status request in flight: %s)',
    async (inFlight) => {
      const { queryClient, rerender } = renderStart(choice);
      let finishRequest = (_status: object) => {};
      if (inFlight) {
        void queryClient
          .fetchQuery({
            queryKey: SESSION_STATUS_KEY,
            queryFn: () =>
              new Promise<object>((resolve) => {
                finishRequest = resolve;
              }),
          })
          .catch(() => {});
      }

      fireEvent.click(screen.getByText('Start'));
      await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
      mocks.router.replace.mockClear();

      rerender(
        <SandboxShell>
          <div>conversation</div>
        </SandboxShell>,
      );
      await act(async () => {
        finishRequest(choice);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(screen.getByText('conversation')).toBeInTheDocument();
      expect(mocks.router.replace).not.toHaveBeenCalled();
    },
  );
});
