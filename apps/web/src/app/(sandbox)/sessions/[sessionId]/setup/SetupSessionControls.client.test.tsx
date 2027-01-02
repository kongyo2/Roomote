import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

const SESSION_ID = '6a1f8f1e-0000-4000-8000-000000000001';

const SETUP_NEW_STATUS_KEY = ['setupNew.status'];

const mocks = vi.hoisted(() => ({
  user: { isAdmin: true },
  loadSetupStatus: vi.fn(),
  loadSessionStatus: vi.fn(),
  continueGuided: vi.fn(),
  chooseManual: vi.fn(),
  push: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, error: mocks.toastError },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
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
      chooseManual: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.chooseManual,
        }),
      },
    },
    setupNew: { status: { queryKey: () => SETUP_NEW_STATUS_KEY } },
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
  return queryClient;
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
    mocks.chooseManual.mockResolvedValue({ success: true });
  });

  it('offers every action to the owner of the setup session', async () => {
    await renderControls();

    expect(button('Continue setup')).toBeInTheDocument();
    expect(button('Manual setup')).toBeInTheDocument();
    expect(button('Finish setup')).toBeInTheDocument();
  });

  it('hydrates without an error when the status is already cached', async () => {
    const controls = (queryClient: QueryClient) => (
      <QueryClientProvider client={queryClient}>
        <SetupSessionControls sessionId={SESSION_ID} />
      </QueryClientProvider>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(controls(new QueryClient()));
    document.body.append(container);

    const queryClient = new QueryClient();
    queryClient.setQueryData(['setup.status'], { setupCompletedAt: null });
    queryClient.setQueryData(['setup.sessionStatus'], {
      ready: true,
      sessionId: SESSION_ID,
      completed: false,
    });
    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(container, controls(queryClient), { onRecoverableError }),
    );
    try {
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(button('Continue setup')).toBeInTheDocument();
      expect(button('Finish setup')).toBeInTheDocument();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it('lets another administrator leave guided setup but not continue it', async () => {
    mocks.loadSessionStatus.mockResolvedValue({
      ready: false,
      sessionId: SESSION_ID,
      completed: false,
    });
    await renderControls();

    expect(button('Continue setup')).toBeNull();
    expect(button('Manual setup')).toBeInTheDocument();
    expect(button('Finish setup')).toBeInTheDocument();
  });

  it('shows and requests nothing for members', async () => {
    mocks.user.isAdmin = false;
    await renderControls();

    expect(button('Manual setup')).toBeNull();
    expect(button('Finish setup')).toBeNull();
    expect(mocks.loadSetupStatus).not.toHaveBeenCalled();
    expect(mocks.loadSessionStatus).not.toHaveBeenCalled();
  });

  it('shows nothing and skips the session lookup after setup is complete', async () => {
    mocks.loadSetupStatus.mockResolvedValue({ setupCompletedAt: new Date() });
    await renderControls();

    expect(button('Manual setup')).toBeNull();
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
    expect(button('Manual setup')).toBeNull();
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

  it('disappears by itself when setup completes during the conversation', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      await renderControls();

      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(mocks.loadSessionStatus).toHaveBeenCalledTimes(2);
      expect(button('Finish setup')).toBeInTheDocument();

      mocks.loadSessionStatus.mockResolvedValue({
        ready: false,
        sessionId: null,
        completed: true,
      });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(button('Finish setup')).toBeNull());

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(mocks.loadSessionStatus).toHaveBeenCalledTimes(3);
      expect(mocks.continueGuided).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not poll in a session other than the setup session', async () => {
    mocks.loadSessionStatus.mockResolvedValue({
      ready: true,
      sessionId: 'another-session',
      completed: false,
    });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      await renderControls();

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(mocks.loadSessionStatus).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks before switching to manual setup', async () => {
    await renderControls();

    fireEvent.click(button('Manual setup')!);

    expect(
      screen.getByRole('dialog', { name: 'Switch to manual setup?' }),
    ).toHaveAccessibleDescription(
      'Roomote stops its current setup response. The conversation is kept.',
    );

    fireEvent.click(button('Stay here')!);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.chooseManual).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('opens the checklist once the cached setup status is manual', async () => {
    const queryClient = await renderControls();
    queryClient.setQueryData(SETUP_NEW_STATUS_KEY, {});
    let finishRefresh = (_status: object) => {};
    mocks.loadSessionStatus.mockReturnValue(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );

    fireEvent.click(button('Manual setup')!);
    fireEvent.click(button('Switch')!);

    await waitFor(() =>
      expect(mocks.loadSessionStatus).toHaveBeenCalledTimes(2),
    );
    expect(mocks.chooseManual).toHaveBeenCalledOnce();
    expect(button('Switch')).toBeDisabled();
    expect(button('Stay here')).toBeDisabled();
    expect(mocks.push).not.toHaveBeenCalled();

    const manual = { mode: 'manual', sessionId: null, completed: false };
    finishRefresh(manual);

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/setup'));
    expect(queryClient.getQueryData(['setup.sessionStatus'])).toEqual(manual);
    expect(queryClient.getQueryState(SETUP_NEW_STATUS_KEY)?.isInvalidated).toBe(
      true,
    );
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('stays and can switch again after a failure', async () => {
    mocks.chooseManual.mockRejectedValueOnce(new Error('Try again later.'));
    await renderControls();

    fireEvent.click(button('Manual setup')!);
    fireEvent.click(button('Switch')!);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Try again later.'),
    );
    expect(mocks.push).not.toHaveBeenCalled();
    await waitFor(() => expect(button('Switch')).toBeEnabled());

    fireEvent.click(button('Switch')!);

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/setup'));
  });

  it('disappears when setup was completed before the switch', async () => {
    mocks.chooseManual.mockRejectedValue(
      new Error('Setup is already complete.'),
    );
    await renderControls();
    mocks.loadSetupStatus.mockResolvedValue({ setupCompletedAt: new Date() });

    fireEvent.click(button('Manual setup')!);
    fireEvent.click(button('Switch')!);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.toastError).toHaveBeenCalledWith('Setup is already complete.');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
