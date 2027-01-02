import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { FileDiffBlock } from './FileDiffBlock';

describe('FileDiffBlock', () => {
  it('keeps the header square above the code in both states', () => {
    render(
      <FileDiffBlock
        id="file"
        rootRef={createRef<HTMLDivElement>()}
        defaultVisible
        file={{
          path: 'src/total.ts',
          lines: [{ type: 'add', content: 'const total = 1;' }],
          additions: 1,
          deletions: 0,
          isNew: false,
          isDeleted: false,
        }}
      />,
    );

    const header = screen.getByRole('button', { name: /src\/total\.ts/ });

    for (const state of ['closed', 'open']) {
      expect(header).toHaveAttribute('data-state', state);
      expect(header).toHaveClass('focus-inset', 'rounded-b-none');
      expect(screen.getByText(/const total/)).toBeInTheDocument();
      fireEvent.click(header);
    }
  });
});
