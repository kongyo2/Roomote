import { render } from '@testing-library/react';

import { AnimatedIcon } from './animated-icon';

describe('AnimatedIcon', () => {
  it.each(['thinking', 'symbol'] as const)(
    'renders %s with a static version for reduced motion',
    (name) => {
      const { container } = render(
        <AnimatedIcon name={name} className="size-4 text-info" />,
      );
      const root = container.firstElementChild;
      const [animated, still] = Array.from(root?.children ?? []);

      expect(root).toHaveClass('inline-flex', 'size-4', 'text-info');
      expect(root).not.toHaveClass('size-6');
      expect(root?.children).toHaveLength(2);

      expect(animated).toHaveClass('motion-reduce:hidden');
      expect(animated).toHaveAttribute('aria-hidden', 'true');
      expect(
        animated?.querySelector('animateTransform[repeatCount="indefinite"]'),
      ).toBeInTheDocument();

      expect(still).toHaveClass('motion-safe:hidden');
      expect(still).toHaveAttribute('aria-hidden', 'true');
      expect(still?.querySelector('path')).toBeInTheDocument();
      expect(
        still?.querySelector('animate, animateTransform'),
      ).not.toBeInTheDocument();
    },
  );
});
