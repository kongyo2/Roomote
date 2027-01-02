import { render, screen } from '@testing-library/react';

const { state, fetchQueryMock } = vi.hoisted(() => ({
  state: {
    computeReady: false,
    repositoryCount: 1,
    starterTaskIds: [] as string[],
  },
  fetchQueryMock: vi.fn(),
}));

vi.mock('@/components/system', () => ({
  ArrowLeft: () => <svg aria-hidden="true" />,
  Button: () => null,
  Container: () => <svg data-testid="card-icon" />,
}));

vi.mock('@/trpc/client', () => ({
  useTRPC: () => ({
    setup: {
      sessionStatus: { queryOptions: () => ({ query: 'session-status' }) },
    },
    setupNew: {
      status: {
        queryKey: () => ['setup-new-status'],
        queryOptions: () => ({ query: 'setup-new-status' }),
      },
      saveComputeProviderChoice: { mutationOptions: () => ({}) },
    },
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useQuery: () => ({
    data: {
      computeSetup: {
        setupSatisfied: state.computeReady,
        selectedProvider: null,
      },
      setupNewState: {
        setupSession: {
          starterTaskSelection: { taskIds: state.starterTaskIds },
        },
      },
      sourceControlSetup: {
        providers: [
          { connected: true, repositoryCount: state.repositoryCount },
        ],
      },
    },
  }),
  useQueryClient: () => ({
    fetchQuery: fetchQueryMock,
    invalidateQueries: vi.fn(),
  }),
}));

vi.mock('./SandboxConfiguration', () => ({
  SandboxConfiguration: () => <div>Sandbox configuration</div>,
}));

vi.mock('./SandboxProviderPicker', () => ({
  SandboxProviderPicker: ({ question }: { question?: string }) => (
    <div>
      Sandbox provider picker
      <p>{question ?? 'Default question'}</p>
    </div>
  ),
}));

import { SetupSandboxCard } from './SetupSandboxCard';

describe('SetupSandboxCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.computeReady = false;
    state.repositoryCount = 1;
    state.starterTaskIds = [];
  });

  it('stays hidden before starter work is selected', () => {
    render(<SetupSandboxCard />);

    expect(screen.queryByText('Sandbox provider picker')).toBeNull();
  });

  it('offers sandbox setup after coding work is selected', () => {
    state.starterTaskIds = ['speed-up-ci'];

    render(<SetupSandboxCard />);

    expect(screen.getByText('Sandbox provider picker')).toBeInTheDocument();
  });

  it('stays hidden without synchronized repositories', () => {
    state.starterTaskIds = ['speed-up-ci'];
    state.repositoryCount = 0;

    render(<SetupSandboxCard />);

    expect(screen.queryByText('Sandbox provider picker')).toBeNull();
  });

  it('stays hidden once compute setup is ready', () => {
    state.computeReady = true;
    state.starterTaskIds = ['speed-up-ci'];

    render(<SetupSandboxCard />);

    expect(screen.queryByText('Sandbox provider picker')).toBeNull();
    expect(fetchQueryMock).not.toHaveBeenCalled();
  });

  it('speaks as the agent in the setup conversation', () => {
    render(<SetupSandboxCard forceVisible />);

    expect(
      screen.getByRole('heading', { name: 'I need a sandbox to run tasks' }),
    ).toBeVisible();
    expect(screen.getByTestId('card-icon')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Tasks run in isolated VMs called sandboxes, where I can verify my work.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Default question')).toBeVisible();
  });

  it('uses neutral copy without a card title or icon in a checklist', () => {
    render(<SetupSandboxCard forceVisible presentation="checklist" />);

    expect(screen.getByText('Tasks run in isolated sandboxes.')).toBeVisible();
    expect(screen.getByText('Where should tasks run?')).toBeVisible();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByTestId('card-icon')).toBeNull();
  });
});
