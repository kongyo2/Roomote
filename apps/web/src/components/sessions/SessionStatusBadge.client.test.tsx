import { render, screen } from '@testing-library/react';

import { SessionStatusBadge } from './SessionStatusBadge';

it.each([
  ['active', 'active', 'text-info', 'lucide-loader-circle'],
  [
    'needs_input',
    'needs input',
    'text-warning',
    'lucide-message-circle-question-mark',
  ],
  ['blocked', 'blocked', 'text-destructive', 'lucide-octagon-alert'],
  ['ready', 'ready', 'text-success', 'lucide-circle-check'],
])('shows %s with its word, color and icon', (status, label, color, icon) => {
  render(<SessionStatusBadge status={status} />);

  const badge = screen.getByText(label);
  expect(badge).toHaveClass(color);
  expect(badge.querySelector('svg')).toHaveClass(icon);
});
