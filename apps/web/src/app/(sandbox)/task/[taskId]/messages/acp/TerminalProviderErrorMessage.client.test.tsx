'use client';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY } from '@roomote/types';

import { TerminalProviderErrorMessage } from './TerminalProviderErrorMessage';

describe('TerminalProviderErrorMessage', () => {
  afterEach(cleanup);

  it('renders a terminal provider error as an alert', () => {
    render(
      <TerminalProviderErrorMessage
        data={{
          [TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY]: {
            errorSummary: 'The provider returned an error: API key is invalid.',
          },
        }}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Provider error');
    expect(screen.getByRole('alert')).toHaveClass('callout-destructive');
    expect(
      screen.getByTestId('terminal-provider-error-summary'),
    ).toHaveTextContent('The provider returned an error: API key is invalid.');
    expect(
      screen.queryByTestId('terminal-provider-error-models'),
    ).not.toBeInTheDocument();
  });

  it('names the models that were tried', () => {
    render(
      <TerminalProviderErrorMessage
        data={{
          [TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY]: {
            errorSummary: 'The provider returned an error: API key is invalid.',
            modelsTried: ['openai/a', 'anthropic/b', 'google/c'],
          },
        }}
      />,
    );

    expect(
      screen.getByTestId('terminal-provider-error-models'),
    ).toHaveTextContent('Models tried: openai/a, anthropic/b, google/c.');
  });

  it('does not render malformed terminal error data', () => {
    const { container } = render(
      <TerminalProviderErrorMessage
        data={{ [TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY]: {} }}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
