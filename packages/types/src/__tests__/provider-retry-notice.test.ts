import { describe, expect, it } from 'vitest';

import { MAX_MODEL_FALLBACKS_PER_ROLE } from '../model-fallbacks';
import {
  getModelFallbackNoticeFromMessageData,
  getSubagentModelsFailedFromMessageData,
  PROVIDER_RETRY_NOTICE_PAYLOAD_KEY,
  SUBAGENT_MODELS_FAILED_PAYLOAD_KEY,
  TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY,
  getProviderRetryNoticeFromMessageData,
  getTerminalProviderErrorFromMessageData,
  parseProviderRetryNotice,
  parseTerminalProviderError,
} from '../provider-retry-notice';

it('parses a model fallback notice', () => {
  expect(
    getModelFallbackNoticeFromMessageData({
      modelFallbackNotice: {
        role: 'coding',
        trigger: 'immediate',
        fromProvider: 'openai',
        fromModelId: 'openai/a',
        errorSummary: 'Out of credits',
        toProvider: 'anthropic',
        toModelId: 'anthropic/b',
        toReasoningEffort: 'high',
      },
    }),
  ).toMatchObject({ role: 'coding', toReasoningEffort: 'high' });
});

describe('getSubagentModelsFailedFromMessageData', () => {
  const failure = {
    agentType: 'explore',
    errorSummary: 'Invalid API key',
    modelsTried: ['openai/a', 'anthropic/b'],
  };

  it('reads a failed subagent and the models it tried', () => {
    expect(
      getSubagentModelsFailedFromMessageData({
        [SUBAGENT_MODELS_FAILED_PAYLOAD_KEY]: {
          ...failure,
          agentType: ' explore ',
          modelsTried: ['openai/a', 7, ' ', ' anthropic/b '],
        },
      }),
    ).toEqual(failure);
  });

  it.each([
    ['no data', null],
    ['no failure', {}],
    ['no agent', { ...failure, agentType: ' ' }],
    ['no error', { ...failure, errorSummary: undefined }],
    ['no models', { ...failure, modelsTried: undefined }],
    ['one model', { ...failure, modelsTried: ['openai/a', ''] }],
  ])('rejects %s', (_case, value) => {
    expect(
      getSubagentModelsFailedFromMessageData(
        value && { [SUBAGENT_MODELS_FAILED_PAYLOAD_KEY]: value },
      ),
    ).toBeNull();
  });
});

describe('parseProviderRetryNotice', () => {
  it('accepts a complete provider retry notice payload', () => {
    expect(
      parseProviderRetryNotice({
        kind: 'rate_limit',
        attemptNumber: 2,
        maxAttempts: 3,
        delayMs: 5_000,
        retryAtMs: 1_700_000_000_000,
        errorSummary: 'Too many requests',
      }),
    ).toEqual({
      kind: 'rate_limit',
      attemptNumber: 2,
      maxAttempts: 3,
      delayMs: 5_000,
      retryAtMs: 1_700_000_000_000,
      errorSummary: 'Too many requests',
    });
  });

  it('rejects incomplete payloads', () => {
    expect(
      parseProviderRetryNotice({
        kind: 'provider_error',
        attemptNumber: 1,
      }),
    ).toBeNull();
  });
});

describe('getProviderRetryNoticeFromMessageData', () => {
  it('reads the structured notice from message data', () => {
    expect(
      getProviderRetryNoticeFromMessageData({
        [PROVIDER_RETRY_NOTICE_PAYLOAD_KEY]: {
          kind: 'provider_error',
          attemptNumber: 1,
          maxAttempts: 1,
          errorSummary: 'Upstream reset',
        },
      }),
    ).toEqual({
      kind: 'provider_error',
      attemptNumber: 1,
      maxAttempts: 1,
      errorSummary: 'Upstream reset',
    });
  });
});

describe('terminal provider errors', () => {
  it('reads a structured terminal provider error from message data', () => {
    expect(
      getTerminalProviderErrorFromMessageData({
        [TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY]: {
          errorSummary: 'The provider returned an error: API key is invalid.',
        },
      }),
    ).toEqual({
      errorSummary: 'The provider returned an error: API key is invalid.',
    });
  });

  it('reads the models tried and drops unusable entries', () => {
    expect(
      parseTerminalProviderError({
        errorSummary: 'Failed.',
        modelsTried: [' openai/a ', '', 7, null, 'anthropic/b'],
      }),
    ).toEqual({
      errorSummary: 'Failed.',
      modelsTried: ['openai/a', 'anthropic/b'],
    });
    for (const modelsTried of [undefined, 'openai/a', [], [' ']]) {
      expect(
        parseTerminalProviderError({ errorSummary: 'Failed.', modelsTried }),
      ).toEqual({ errorSummary: 'Failed.' });
    }
  });

  it('limits the models tried to one role list and its starting model', () => {
    const modelsTried = Array.from({ length: 20 }, (_, i) => `openai/${i}`);
    expect(
      parseTerminalProviderError({ errorSummary: 'Failed.', modelsTried })
        ?.modelsTried,
    ).toEqual(modelsTried.slice(0, MAX_MODEL_FALLBACKS_PER_ROLE + 1));
  });

  it('rejects terminal errors without a usable summary', () => {
    expect(parseTerminalProviderError({ errorSummary: ' ' })).toBeNull();
  });
});
