import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  toastError: vi.fn(),
  loadStatus: vi.fn(),
  complete: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/trpc/client', () => ({
  useTRPC: () => ({
    setup: {
      status: { queryKey: () => ['setup.status'] },
      sessionStatus: { queryKey: () => ['setup.sessionStatus'] },
      complete: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.complete,
        }),
      },
    },
    setupNew: {
      status: {
        queryKey: () => ['setupNew.status'],
        queryOptions: (_input: undefined, options: object) => ({
          ...options,
          queryKey: ['setupNew.status'],
          queryFn: mocks.loadStatus,
        }),
      },
    },
    onboarding: { status: { queryKey: () => ['onboarding.status'] } },
  }),
}));

import { FinishSetupButton } from './FinishSetupButton';

function setupStatus({
  repositoryCount = 1,
  connected = true,
  sandbox = true,
  starterTaskIds,
}: {
  repositoryCount?: number;
  connected?: boolean;
  sandbox?: boolean;
  starterTaskIds?: string[];
} = {}) {
  return {
    sourceControlSetup: {
      providers: [
        { connected: false, repositoryCount: 0 },
        { connected, repositoryCount },
      ],
    },
    computeSetup: { setupSatisfied: sandbox },
    setupNewState: {
      setupSession: {
        starterTaskSelection: starterTaskIds
          ? { taskIds: starterTaskIds }
          : null,
      },
    },
  };
}

async function renderButton(
  props: ComponentProps<typeof FinishSetupButton> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
  const ui = (current: typeof props) => (
    <QueryClientProvider client={queryClient}>
      <FinishSetupButton {...current} />
    </QueryClientProvider>
  );
  const view = render(ui(props));
  await waitFor(() => expect(mocks.loadStatus).toHaveBeenCalled());
  // Let the status query settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    invalidateQueries,
    rerender: (next: typeof props) => view.rerender(ui(next)),
  };
}

function clickFinish() {
  fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
}

describe('FinishSetupButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadStatus.mockResolvedValue(setupStatus());
    mocks.complete.mockResolvedValue({
      success: true,
      completionState: 'completed',
    });
  });

  it('finishes at once when a repository and a sandbox are set up', async () => {
    await renderButton();

    clickFinish();

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(mocks.complete.mock.calls[0]?.[0]).toBeUndefined();
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [
      'both',
      { connected: false, sandbox: false },
      'Not set up yet: source control and a sandbox. You can add what is missing later in Settings.',
    ],
    [
      'repositories of a connected provider',
      { repositoryCount: 0 },
      'Not set up yet: source control. You can add what is missing later in Settings.',
    ],
    [
      'the sandbox',
      { sandbox: false },
      'Not set up yet: a sandbox. You can add what is missing later in Settings.',
    ],
    [
      'the sandbox that selected starter tasks wait for',
      { sandbox: false, starterTaskIds: ['speed-up-ci'] },
      'Not set up yet: a sandbox. You can add what is missing later in Settings. The starter tasks you selected will not start.',
    ],
    [
      'the sandbox after no starter task was selected',
      { sandbox: false, starterTaskIds: [] },
      'Not set up yet: a sandbox. You can add what is missing later in Settings.',
    ],
    [
      'repositories after the starter tasks could start',
      { repositoryCount: 0, starterTaskIds: ['speed-up-ci'] },
      'Not set up yet: source control. You can add what is missing later in Settings.',
    ],
  ])('asks first when missing %s', async (_name, state, description) => {
    mocks.loadStatus.mockResolvedValue(setupStatus(state));
    await renderButton();

    clickFinish();

    const dialog = screen.getByRole('dialog', { name: 'Finish setup?' });
    expect(dialog).toHaveAccessibleDescription(description);
    expect(mocks.complete).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Finish setup' }),
    );
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
    expect(mocks.complete).toHaveBeenCalledOnce();
  });

  it('can be disabled, also while it asks', async () => {
    mocks.loadStatus.mockResolvedValue(setupStatus({ sandbox: false }));
    const { rerender } = await renderButton();
    clickFinish();

    rerender({ disabled: true });

    for (const button of screen.getAllByRole('button', {
      name: 'Finish setup',
      hidden: true,
    })) {
      expect(button).toBeDisabled();
    }
    expect(
      screen.getAllByRole('button', { name: 'Finish setup', hidden: true }),
    ).toHaveLength(2);
  });

  it('keeps setup open when the administrator decides to continue', async () => {
    mocks.loadStatus.mockResolvedValue(setupStatus({ sandbox: false }));
    await renderButton();

    clickFinish();
    fireEvent.click(screen.getByRole('button', { name: 'Keep setting up' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it.each([
    ['is loading', () => new Promise(() => {})],
    ['failed to load', () => Promise.reject(new Error('unavailable'))],
  ])('asks without naming gaps when the status %s', async (_name, load) => {
    mocks.loadStatus.mockImplementation(load);
    await renderButton();

    clickFinish();

    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      'You can add what is missing later in Settings.',
    );
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('refreshes every setup status before it opens Home', async () => {
    const { invalidateQueries } = await renderButton();
    let releaseRefresh = () => {};
    const refreshed = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    invalidateQueries.mockReturnValue(refreshed);

    clickFinish();

    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledTimes(4));
    expect(
      invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey),
    ).toEqual([
      ['setup.status'],
      ['setup.sessionStatus'],
      ['setupNew.status'],
      ['onboarding.status'],
    ]);
    expect(mocks.router.replace).not.toHaveBeenCalled();

    await act(async () => releaseRefresh());
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
  });

  it('stays usable after a failure', async () => {
    mocks.loadStatus.mockResolvedValue(setupStatus({ sandbox: false }));
    mocks.complete.mockRejectedValueOnce(new Error('Setup could not finish.'));
    await renderButton();

    clickFinish();
    const confirm = within(screen.getByRole('dialog')).getByRole('button', {
      name: 'Finish setup',
    });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Setup could not finish.'),
    );
    expect(mocks.router.replace).not.toHaveBeenCalled();
    await waitFor(() => expect(confirm).toBeEnabled());

    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
  });
});
