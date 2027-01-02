import { render, screen } from '@testing-library/react';

import { Alert, AlertDescription, AlertTitle } from './alert';

describe('Alert', () => {
  it.each([
    ['notice', 'info'],
    ['warning', 'warning'],
    ['destructive', 'destructive'],
  ] as const)(
    'gives the icon and the title of a %s alert its colour, not the text',
    (variant, colour) => {
      render(
        <Alert variant={variant}>
          <AlertTitle>Title</AlertTitle>
          <AlertDescription>Description</AlertDescription>
        </Alert>,
      );

      const alert = screen.getByRole('alert');

      expect(alert).toHaveClass(
        'text-foreground',
        `[&>svg]:text-${colour}`,
        `**:data-[slot=alert-title]:text-${colour}`,
      );
      expect(alert).toHaveClass('border', `bg-${colour}-soft`);
      expect(screen.getByText('Description').className).not.toContain(
        `text-${colour}`,
      );
    },
  );

  it.each(['notice', 'warning', 'destructive'] as const)(
    'lets a caller remove the border of a %s alert',
    (variant) => {
      render(<Alert variant={variant} className="rounded-none border-0" />);

      const alert = screen.getByRole('alert');

      expect(alert).toHaveClass('border-0');
      expect(alert).not.toHaveClass('border');
      // These set their own border width after `border-0`.
      expect(alert.className).not.toContain('callout-');
    },
  );
});
