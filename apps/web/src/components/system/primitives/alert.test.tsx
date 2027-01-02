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

  it('keeps the icon beside the text and only wraps actions below it', () => {
    render(
      <Alert variant="destructive">
        <svg data-testid="icon" />
        <AlertDescription>Invalid email or password</AlertDescription>
        <button>Retry</button>
      </Alert>,
    );

    const alert = screen.getByRole('alert');
    const content = screen.getByText('Invalid email or password').parentElement;

    // The icon stays a direct child, because `[&>svg]` sizes and colours it.
    expect(screen.getByTestId('icon').parentElement).toBe(alert);
    expect(alert).toHaveClass('flex-wrap', 'md:flex-nowrap');
    expect(alert).not.toHaveClass('flex-col');
    expect(content).toHaveClass('min-w-0', 'flex-1');
    expect(content).not.toHaveClass('contents');
    expect(screen.getByRole('button').parentElement).toHaveClass('basis-full');
  });

  it('does not wrap when there is no action', () => {
    render(
      <Alert variant="notice">
        <svg />
        <p>Long text that is not in a description</p>
      </Alert>,
    );

    expect(screen.getByRole('alert')).not.toHaveClass('flex-wrap');
  });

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
