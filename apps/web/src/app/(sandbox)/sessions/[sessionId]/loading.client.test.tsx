import { render, screen } from '@testing-library/react';

import LoadingSession from './loading';

describe('Session route loading state', () => {
  it('provides immediate, accessible navigation feedback', () => {
    render(<LoadingSession />);

    expect(
      screen.getByRole('status', { name: 'Loading session' }),
    ).toBeInTheDocument();
  });

  it('draws the frame, header line and composer of the loaded session', () => {
    render(<LoadingSession />);

    const status = screen.getByRole('status', { name: 'Loading session' });

    expect(status).toHaveClass('bg-sidebar');
    expect(status.querySelector('.rounded-3xl.bg-background')).not.toBeNull();
    expect(status.querySelector('header')).toHaveClass(
      'border-b',
      'border-border',
    );
    expect(status.querySelector('.composer-frame')).not.toBeNull();
  });
});
