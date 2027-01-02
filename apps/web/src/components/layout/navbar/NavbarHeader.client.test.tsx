import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ReactNode,
} from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  setOpen: vi.fn(),
  user: {},
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={typeof href === 'string' ? href : '#'} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/components/system', async () => ({
  BrandIcon: (await import('@/components/system/custom/logos/brand-icon'))
    .BrandIcon,
  Button: ({
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Plus: () => <svg aria-hidden="true" />,
  Search: () => <svg aria-hidden="true" />,
}));

vi.mock('@/components/layout/CommandPaletteContext', () => ({
  useCommandPalette: () => ({
    setOpen: state.setOpen,
  }),
}));

vi.mock('@/hooks/useUser', () => ({
  useAuthorizedUser: () => state.user,
}));

vi.mock('../UserMenu', () => ({
  UserMenu: () => <div>UserMenu</div>,
}));

vi.mock('@/components/tasks/NewTaskDialog', () => ({
  NewTaskDialog: ({ open }: { open: boolean }) => (
    <div data-testid="new-task-dialog" data-open={String(open)} />
  ),
}));

vi.mock('./NavbarDrawer', () => ({
  NavbarDrawer: ({ onNewSession }: { onNewSession?: () => void }) => {
    return (
      <button type="button" onClick={onNewSession}>
        Drawer New Session
      </button>
    );
  },
}));

import { NavbarHeader } from './NavbarHeader';

describe('NavbarHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the current Roomote mark in the mobile header', () => {
    render(<NavbarHeader />);

    const home = screen.getByRole('link');
    expect(home).toHaveAttribute('href', '/');
    // An inline link would add the descender of a text line below the mark.
    expect(home).toHaveClass('flex');
    const mark = screen.getByRole('img', { name: 'Roomote' });
    expect(mark).toHaveClass('text-primary');
    expect(mark.style.maskImage).toContain('/logos/r.svg');
  });

  it('opens the command palette from the mobile search button', () => {
    render(<NavbarHeader />);

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(state.setOpen).toHaveBeenCalledWith(true);
  });

  it('opens a new session dialog from beside the mobile logo', () => {
    render(<NavbarHeader />);

    const logo = screen.getByRole('img', { name: 'Roomote' });
    const newSessionButton = screen.getByRole('button', {
      name: 'New Session',
    });

    expect(logo.compareDocumentPosition(newSessionButton)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    fireEvent.click(newSessionButton);

    expect(screen.getByTestId('new-task-dialog')).toHaveAttribute(
      'data-open',
      'true',
    );
  });

  it('opens the same new session dialog from the mobile drawer', () => {
    render(<NavbarHeader />);

    fireEvent.click(screen.getByRole('button', { name: 'Drawer New Session' }));

    expect(screen.getByTestId('new-task-dialog')).toHaveAttribute(
      'data-open',
      'true',
    );
  });
});
