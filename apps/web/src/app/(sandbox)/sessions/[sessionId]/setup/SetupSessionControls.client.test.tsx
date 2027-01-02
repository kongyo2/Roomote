import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

const SESSION_ID = '6a1f8f1e-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  user: { isAdmin: true },
  loadSetupStatus: vi.fn(),
  loadSessionStatus: vi.fn(),
  continueGuided: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, error: mocks.toastError },
}));
vi.mock('@/hooks/useUser', () => ({
  useUser: () => ({ user: mocks.user }),
}));
vi.mock('@/app/(onboarding)/setup/FinishSetupButton', () => ({
  FinishSetupButton: () => <button type="button">Finish setup</button>,
}));
vi.mock('@/trpc/client', () => ({
  useTRPC: () => ({
    setup: {
      status: {
        queryKey: () => ['setup.status'],
        queryOptions: (_input: undefined, options: object) => ({
          ...options,
          queryKey: ['setup.status'],
          queryFn: mocks.loadSetupStatus,
        }),
      },
      sessionStatus: {
        queryKey: () => ['setup.sessionStatus'],
        queryOptions: (_input: undefined, options: object) => ({
          ...options,
          queryKey: ['setup.sessionStatus'],
          queryFn: mocks.loadSessionStatus,
        }),
      },
      continueGuided: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.continueGuided,
        }),
      },
    },
    setupNew: { status: { queryKey: () => ['setupNew.status'] } },
  }),
}));

import { SetupSessionControls } from './SetupSessionControls';

async function renderControls() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <SetupSessionControls sessionId={SESSION_ID} />
    </QueryClientProvider>,
  );
  // Let both status queries settle; the second starts after the first.
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const button = (name: string) => screen.queryByRole('button', { name });

describe('SetupSessionControls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.isAdmin = true;
    mocks.loadSetupStatus.mockResolvedValue({ setupCompletedAt: null });
    mocks.loadSessionStatus.mockResolvedValue({
      ready: true,
      sessionId: SESSION_ID,
      completed: false,
    });
    mocks.continueGuided.mockResolvedValue({ status: 'started' });
  });

  it('offers both actions to the owner of the setup session', async () => {
    await renderControls();

    expect(button('Continue setup')).toBeInTheDocument();
    expect(button('Finish setup')).toBeInTheDocument();
  });

  it('offers only Finish setup to another administrator', async () => {
    mocks.loadSessionStatus.mockResolvedValue({
      ready: false,
      sessionId: SESSION_ID,
      completed: false,
    });
    await renderControls();

    expect(button('Continue setup')).toBeNull();
    expect(button('Finish setup')).toBeInTheDocument();
  });

  it('shows and requests nothing for members', async () => {
    mocks.user.isAdmin = false;
    await renderControls();

    expect(button('Finish setup')).toBeNull();
    expect(mocks.loadSetupStatus).not.toHaveBeenCalled();
    expect(mocks.loadSessionStatus).not.toHaveBeenCalled();
  });

  it('shows nothing and skips the session lookup after setup is complete', async () => {
    mocks.loadSetupStatus.mockResolvedValue({ setupCompletedAt: new Date() });
    await renderControls();

    expect(button('Finish setup')).toBeNull();
    expect(mocks.loadSessionStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['another session', { sessionId: 'another-session', completed: false }],
    ['no setup session', { sessionId: null, completed: false }],
    ['a setup that just completed', { completed: true }],
  ])('shows nothing for %s', async (_name, status) => {
    mocks.loadSessionStatus.mockResolvedValue({
      ready: true,
      sessionId: SESSION_ID,
      ...status,
    });
    await renderControls();

    expect(mocks.loadSessionStatus).toHaveBeenCalled();
    expect(button('Finish setup')).toBeNull();
  });

  it('continues setup without a message when a response starts', async () => {
    await renderControls();

    fireEvent.click(button('Continue setup')!);

    await waitFor(() => expect(mocks.continueGuided).toHaveBeenCalledOnce());
    await waitFor(() => expect(button('Continue setup')).toBeEnabled());
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.loadSetupStatus).toHaveBeenCalledOnce();
  });

  it('says so when Roomote is already working', async () => {
    mocks.continueGuided.mockResolvedValue({ status: 'already_running' });
    await renderControls();

    fireEvent.click(button('Continue setup')!);

    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledWith(
        'Roomote is still working on setup.',
      ),
    );
  });

  it.each([
    [
      'continuing completes it',
      () => mocks.continueGuided.mockResolvedValue({ status: 'completed' }),
      0,
    ],
    [
      'it was completed elsewhere',
      () =>
        mocks.continueGuided.mockRejectedValue(
          new Error('Setup is already complete.'),
        ),
      1,
    ],
  ])('disappears when %s', async (_name, arrange, errors) => {
    arrange();
    await renderControls();
    mocks.loadSetupStatus.mockResolvedValue({ setupCompletedAt: new Date() });

    fireEvent.click(button('Continue setup')!);

    await waitFor(() => expect(button('Finish setup')).toBeNull());
    expect(mocks.toastError).toHaveBeenCalledTimes(errors);
  });
});
