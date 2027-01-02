import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { RunStatus } from '@roomote/types';

import { isTaskWorking, TaskStatusIndicator } from './TaskStatusIndicator';

vi.mock('@/components/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/system')>()),
  BasicTooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

describe('TaskStatusIndicator', () => {
  it('falls back to the idle state when the phase is missing', () => {
    render(<TaskStatusIndicator status={RunStatus.Idle} />);

    expect(screen.getByText('Idle').parentElement).toHaveClass(
      'text-muted-foreground',
    );
  });

  it.each([
    ['waiting_for_prompt', 'Ready', 'text-success', 'lucide-circle-check'],
    ['running', 'Working', 'text-info', 'lucide-loader-circle'],
    [
      'waiting_for_user_input',
      'Needs input',
      'text-warning',
      'lucide-message-circle-question-mark',
    ],
    [
      'waiting_for_sandbox_provider',
      'Waiting for sandbox provider',
      'text-muted-foreground',
      'lucide-hourglass',
    ],
    ['stopped', 'Stopped', 'text-muted-foreground', 'lucide-circle-stop'],
    ['shutting_down', 'Terminating', 'text-destructive', 'lucide-circle-x'],
  ])('gives %s its own word, colour and icon', (phase, label, color, icon) => {
    render(<TaskStatusIndicator status={RunStatus.Idle} phase={phase} />);

    const root = screen.getByText(label).parentElement;
    expect(root).toHaveClass(color);
    expect(root?.querySelector('svg')).toHaveClass(icon);
  });

  it('cuts the one long label where space is short and keeps its full text', () => {
    const { rerender } = render(
      <TaskStatusIndicator phase="waiting_for_sandbox_provider" />,
    );
    const label = screen.getByText('Waiting for sandbox provider');
    expect(label).toHaveClass('@min-[430px]:truncate');
    expect(label).toHaveAttribute('title', 'Waiting for sandbox provider');

    rerender(<TaskStatusIndicator phase="running" />);
    expect(screen.getByText('Working')).not.toHaveClass(
      '@min-[430px]:truncate',
    );
    expect(screen.getByText('Working')).not.toHaveAttribute('title');
  });

  it('shows an error in place of the phase', () => {
    render(
      <TaskStatusIndicator phase="running" lastErrorMessage="Out of memory" />,
    );

    const root = screen.getByText('Error').parentElement;
    expect(root).toHaveClass('text-destructive');
    expect(root?.querySelector('svg')).toHaveClass('lucide-octagon-alert');
    expect(root?.querySelector('svg')).not.toHaveClass('animate-spin');
  });

  it('names the compact icon without showing text', () => {
    render(<TaskStatusIndicator compact status={RunStatus.Running} />);

    expect(screen.queryByText('Working')).not.toBeInTheDocument();
    const indicator = screen.getByRole('img', { name: 'Working' });
    expect(indicator).toHaveClass('text-info');
    expect(indicator.querySelector('svg')).toHaveClass('animate-spin');
    expect(indicator.querySelector('svg')).toHaveStyle({ strokeWidth: '2.5' });
  });
});

describe('isTaskWorking', () => {
  it('is true only while the run works', () => {
    expect(isTaskWorking({ status: RunStatus.Running })).toBe(true);
    expect(
      isTaskWorking({
        status: RunStatus.Running,
        phase: 'waiting_for_user_input',
      }),
    ).toBe(false);
    expect(
      isTaskWorking({ status: RunStatus.Running, lastErrorMessage: 'Failed' }),
    ).toBe(false);
    expect(isTaskWorking({ status: RunStatus.Completed })).toBe(false);
  });
});
