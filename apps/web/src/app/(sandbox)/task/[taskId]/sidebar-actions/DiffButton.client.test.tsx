import type { ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';

import type { SideNavItem } from '@/components/layout/side-nav/SideNavItem';

vi.mock('@/components/layout/side-nav/SideNavItem', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/components/layout/side-nav/SideNavItem')
    >();

  return {
    SideNavItem: ({
      tooltip,
      ...props
    }: ComponentProps<typeof SideNavItem>) => (
      <actual.SideNavItem {...props} data-tooltip={tooltip} />
    ),
  };
});

import { DiffButton } from './DiffButton';

describe('DiffButton', () => {
  it('keeps the Inspect changes label when the panel is already open', () => {
    render(
      <DiffButton
        active={true}
        onClick={() => {}}
        changedFileCount={3}
        isLoading={false}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Inspect changes' });
    const badge = screen.getByText('3');

    expect(trigger).toHaveAttribute('data-tooltip', 'Inspect changes');
    expect(badge).toHaveClass('bg-primary', 'text-primary-foreground');
    expect(trigger.querySelector('svg')).toBeInTheDocument();
  });

  it('shortens a large count so that the icon stays visible', () => {
    render(
      <DiffButton
        active={false}
        onClick={() => {}}
        changedFileCount={12}
        isLoading={false}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Inspect changes' }),
    ).toBeEnabled();
    expect(screen.getByText('9+')).toBeInTheDocument();
  });

  it('shows no pending changes when the button is inactive and empty', () => {
    render(
      <DiffButton
        active={false}
        onClick={() => {}}
        changedFileCount={0}
        isLoading={false}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Inspect changes' });

    expect(trigger).toHaveAttribute('data-tooltip', 'No pending changes');
    expect(trigger).toBeDisabled();
  });
});
