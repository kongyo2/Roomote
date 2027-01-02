import { render } from '@testing-library/react';

import { Loading } from './Loading';

describe('Loading', () => {
  it('shows the Roomote mark when it fills a page', () => {
    const { container } = render(<Loading layout="authenticated" />);

    expect(container.querySelector('[data-slot="animated-icon"]')).toHaveClass(
      'text-primary',
    );
  });

  it('keeps the plain spinner in the colour of the control around it', () => {
    const { container } = render(<Loading />);

    expect(
      container.querySelector('[data-slot="animated-icon"]'),
    ).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-loader-circle')).toHaveClass(
      'animate-spin',
    );
  });
});
