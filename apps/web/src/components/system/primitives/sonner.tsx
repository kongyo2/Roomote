'use client';

import { useTheme } from 'next-themes';
import { Toaster as Sonner, ToasterProps } from 'sonner';

import { CircleCheck, Info, OctagonAlert, TriangleAlert } from './icons';

// Clears the session and task composers at the bottom of the window, so that
// Send and the other composer tools stay usable while a toast is shown.
const COMPOSER_CLEARANCE = { bottom: '9.25rem' };

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      offset={COMPOSER_CLEARANCE}
      mobileOffset={COMPOSER_CLEARANCE}
      icons={{
        success: <CircleCheck className="size-4 text-success" />,
        error: <OctagonAlert className="size-4 text-destructive" />,
        warning: <TriangleAlert className="size-4 text-warning" />,
        info: <Info className="size-4 text-info" />,
      }}
      style={
        {
          fontFamily: 'inherit',
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': '0.875rem',
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
