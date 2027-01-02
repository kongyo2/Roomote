import { act, render, screen } from '@testing-library/react';
import { toast } from 'sonner';

import { Toaster } from './sonner';

describe('Toaster', () => {
  it('stays above the composer and uses the font of the app', async () => {
    render(<Toaster />);
    act(() => {
      toast.success('Saved');
    });

    const toaster = (await screen.findByText('Saved')).closest<HTMLElement>(
      '[data-sonner-toaster]',
    );

    expect(toaster?.style.getPropertyValue('--offset-bottom')).toBe('9.25rem');
    expect(toaster?.style.getPropertyValue('--mobile-offset-bottom')).toBe(
      '9.25rem',
    );
    expect(toaster?.style.fontFamily).toBe('inherit');
  });
});
