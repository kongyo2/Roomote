import { cleanup, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  pathname: '/',
  replace: vi.fn(),
  isAdmin: true,
  setupCompletedAt: null as string | null,
  sessionStatus: undefined as
    | { mode: string; sessionId: string | null; completed: boolean }
    | undefined,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ replace: mocks.replace }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey: [key] }: { queryKey: string[] }) => ({
    data:
      key === 'setup.status'
        ? { setupCompletedAt: mocks.setupCompletedAt }
        : key === 'setup.sessionStatus'
          ? mocks.sessionStatus
          : undefined,
    isLoading: key === 'setup.sessionStatus' && !mocks.sessionStatus,
    isError: false,
  }),
}));
vi.mock('@/trpc/client', () => {
  const query = (key: string) => ({
    queryOptions: () => ({ queryKey: [key] }),
  });
  return {
    useTRPC: () => ({
      onboarding: { status: query('onboarding.status') },
      setup: {
        status: query('setup.status'),
        sessionStatus: query('setup.sessionStatus'),
      },
    }),
  };
});
vi.mock('@/hooks/useUser', () => ({
  useUser: () => ({
    authStatus: 'signed-in',
    isSignedIn: true,
    user: { isAdmin: mocks.isAdmin },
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

import { SandboxShell } from './SandboxShell';

function renderShell(pathname: string) {
  mocks.pathname = pathname;
  render(
    <SandboxShell>
      <div>page</div>
    </SandboxShell>,
  );
  expect(screen.getByText('page')).toBeInTheDocument();
}

it('leaves room for the status banner above the shell', () => {
  mocks.pathname = '/task/task-1';
  const { container } = render(
    <SandboxShell>
      <div>page</div>
    </SandboxShell>,
  );

  expect(container.firstElementChild).toHaveClass('h-effective-viewport');
});

describe('SandboxShell during administrator setup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isAdmin = true;
    mocks.setupCompletedAt = null;
    mocks.sessionStatus = undefined;
  });

  it.each(['/sessions/session-2', '/task/task-1'])(
    'allows %s during manual setup',
    (pathname) => {
      mocks.sessionStatus = {
        mode: 'manual',
        sessionId: null,
        completed: false,
      };
      renderShell(pathname);

      expect(mocks.replace).not.toHaveBeenCalled();
    },
  );

  it.each(['/sessions/session-2', '/task/task-1'])(
    'leads from %s to /setup before the choice',
    (pathname) => {
      mocks.sessionStatus = {
        mode: 'choice',
        sessionId: null,
        completed: false,
      };
      renderShell(pathname);

      expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/setup');
    },
  );

  it.each([
    { mode: 'manual', shown: true },
    { mode: 'choice', shown: false },
    { mode: 'guided', shown: false },
    { mode: 'completed', shown: false },
    { mode: 'manual', setupCompletedAt: '2026-01-01', shown: false },
    { mode: 'manual', isAdmin: false, shown: false },
  ])(
    'leads back to the checklist only during manual setup: %o',
    ({ mode, setupCompletedAt = null, isAdmin = true, shown }) => {
      mocks.isAdmin = isAdmin;
      mocks.setupCompletedAt = setupCompletedAt;
      mocks.sessionStatus = {
        mode,
        sessionId: null,
        completed: mode === 'completed',
      };
      renderShell('/task/task-1');

      const link = screen.queryByRole('link', { name: 'Open checklist' });
      if (shown) expect(link).toHaveAttribute('href', '/setup');
      else expect(link).toBeNull();
    },
  );

  it('leads to the guided session, and allows only that one', () => {
    mocks.sessionStatus = {
      mode: 'guided',
      sessionId: 'session-1',
      completed: false,
    };
    renderShell('/sessions/session-1');
    expect(mocks.replace).not.toHaveBeenCalled();

    cleanup();
    renderShell('/task/task-1');
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(
      '/sessions/session-1',
    );
  });

  it('waits for the setup progress', () => {
    renderShell('/task/task-1');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('never redirects once setup is complete', () => {
    mocks.setupCompletedAt = '2026-09-04T12:02:14.782Z';
    mocks.sessionStatus = {
      mode: 'completed',
      sessionId: null,
      completed: true,
    };
    renderShell('/task/task-1');
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
