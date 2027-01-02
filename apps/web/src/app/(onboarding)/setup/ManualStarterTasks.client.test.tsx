import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));
vi.mock('@/trpc/client', () => ({
  useTRPC: () => ({
    setup: {
      startStarterTasks: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.start,
        }),
      },
      sessionStatus: { queryKey: () => ['setup.sessionStatus'] },
    },
    setupNew: { status: { queryKey: () => ['setupNew.status'] } },
  }),
}));

import { SETUP_STARTER_TASKS } from '@/lib/setup-starter-tasks';

import { ManualStarterTasks } from './ManualStarterTasks';

const ready = {
  repositoryConnected: true,
  sandboxReady: true,
  inferenceReady: true,
};
const FAILED = 'This task could not be started.';

function renderTasks(props: Partial<typeof ready> = {}) {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const onStarted = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <ManualStarterTasks {...ready} {...props} onStarted={onStarted} />
    </QueryClientProvider>,
  );
  return { invalidate, onStarted };
}

const checkbox = (name: string) => screen.getByRole('checkbox', { name });
const startButton = () =>
  screen.getByRole('button', { name: 'Start selected tasks' });
const submission = (index: number) =>
  mocks.start.mock.calls[index]![0] as {
    requestId: string;
    taskIds: string[];
  };

describe('ManualStarterTasks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('offers every task with nothing selected', () => {
    renderTasks();

    expect(
      screen.getByText('Starting a task uses your configured provider.'),
    ).toBeVisible();
    for (const { title, description } of SETUP_STARTER_TASKS) {
      expect(checkbox(title)).toBeEnabled();
      expect(checkbox(title)).not.toBeChecked();
      expect(screen.getByText(description)).toBeVisible();
    }
    expect(startButton()).toBeDisabled();
    fireEvent.click(checkbox('Speed up CI'));
    expect(startButton()).toBeEnabled();
    fireEvent.click(checkbox('Speed up CI'));
    expect(startButton()).toBeDisabled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each([
    [
      {
        repositoryConnected: false,
        sandboxReady: false,
        inferenceReady: false,
      },
      'Connect a repository first.',
    ],
    [{ sandboxReady: false, inferenceReady: false }, 'Set up a sandbox first.'],
    [{ inferenceReady: false }, 'Configure an inference provider first.'],
  ])('names the first thing that is missing: %o', (props, reason) => {
    renderTasks(props);

    expect(screen.getAllByText(/ first\.$/).map((e) => e.textContent)).toEqual([
      reason,
    ]);
    for (const { title } of SETUP_STARTER_TASKS) {
      expect(checkbox(title)).toBeDisabled();
    }
    expect(startButton()).toBeDisabled();
  });

  it('links started tasks and retries failed ones with the same request', async () => {
    mocks.start
      .mockResolvedValueOnce([
        { starterTaskId: 'speed-up-ci', taskId: 'task-1' },
        { starterTaskId: 'security-scan', error: FAILED },
      ])
      .mockResolvedValueOnce([
        { starterTaskId: 'security-scan', taskId: 'task-2' },
      ])
      .mockResolvedValueOnce([
        { starterTaskId: 'address-todos', taskId: 'task-3' },
      ]);
    const { onStarted } = renderTasks();

    fireEvent.click(checkbox('Speed up CI'));
    fireEvent.click(checkbox('Security scan'));
    fireEvent.click(startButton());

    // The page stays open, so the link must not replace it.
    const link = await screen.findByRole('link', { name: 'Speed up CI' });
    expect(link).toHaveAttribute('href', '/task/task-1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('checkbox', { name: 'Speed up CI' })).toBeNull();
    expect(screen.getByText(FAILED)).toBeVisible();
    expect(checkbox('Security scan')).toBeChecked();
    expect(onStarted).toHaveBeenCalledOnce();

    fireEvent.click(startButton());
    expect(
      await screen.findByRole('link', { name: 'Security scan' }),
    ).toHaveAttribute('href', '/task/task-2');
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(submission(1)).toEqual({
      requestId: submission(0).requestId,
      taskIds: ['security-scan'],
    });

    fireEvent.click(checkbox('Address TODOs'));
    fireEvent.click(startButton());
    await screen.findByRole('link', { name: 'Address TODOs' });
    expect(submission(2).taskIds).toEqual(['address-todos']);
    expect(submission(2).requestId).not.toBe(submission(0).requestId);

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('keeps the request while the outcome of an earlier submission is unknown', async () => {
    mocks.start
      .mockRejectedValueOnce(new Error('Connection lost.'))
      .mockResolvedValueOnce([
        { starterTaskId: 'address-todos', taskId: 'task-1' },
      ])
      .mockResolvedValueOnce([
        { starterTaskId: 'speed-up-ci', taskId: 'task-2' },
      ]);
    const { invalidate, onStarted } = renderTasks();

    fireEvent.click(checkbox('Speed up CI'));
    fireEvent.click(startButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The selected tasks could not be started.');
    expect(alert).toHaveTextContent('Connection lost.');
    expect(checkbox('Speed up CI')).toBeChecked();
    expect(onStarted).not.toHaveBeenCalled();
    // Setup may have been completed or left elsewhere.
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(
      [['setup.sessionStatus'], ['setupNew.status']],
    );

    // That task may be running, so a later attempt must still be recognized.
    fireEvent.click(checkbox('Speed up CI'));
    fireEvent.click(checkbox('Address TODOs'));
    fireEvent.click(startButton());
    await screen.findByRole('link', { name: 'Address TODOs' });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(checkbox('Speed up CI'));
    fireEvent.click(startButton());
    await screen.findByRole('link', { name: 'Speed up CI' });
    expect(submission(1).requestId).toBe(submission(0).requestId);
    expect(submission(2).requestId).toBe(submission(0).requestId);
  });

  it('accepts one submission at a time', async () => {
    let finish!: (results: unknown[]) => void;
    mocks.start.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderTasks();

    fireEvent.click(checkbox('Speed up CI'));
    fireEvent.click(startButton());

    await waitFor(() => expect(startButton()).toBeDisabled());
    expect(checkbox('Security scan')).toBeDisabled();
    fireEvent.click(startButton());
    expect(mocks.start).toHaveBeenCalledOnce();
    await act(async () =>
      finish([{ starterTaskId: 'speed-up-ci', taskId: 'task-1' }]),
    );
    expect(checkbox('Security scan')).toBeEnabled();
  });
});
