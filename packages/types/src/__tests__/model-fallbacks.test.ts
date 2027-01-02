import {
  MAX_MODEL_FALLBACKS_PER_ROLE,
  MODEL_FALLBACK_AGENT_ROLES,
  MODEL_FALLBACK_PROVIDER_ERROR_RETRIES,
  classifyModelFallbackTrigger,
  formatTriedModelsText,
  normalizeModelFallbackConfig,
  normalizeModelFallbackEntries,
  readModelFallbackChain,
  resolveNextModelFallback,
  scrubDisabledModelsFromRoleEnv,
  serializeModelFallbackChain,
  serializeModelFallbackConfig,
  stripTriedModelsText,
  type ModelFallbackEntry,
} from '../model-fallbacks';

const MODEL_A = 'anthropic/claude-sonnet-4';
const MODEL_B = 'openai/gpt-5.4';
const MODEL_C = 'openrouter/z-ai/glm-5.2';
const DISABLED_MODEL = 'mistral/devstral-medium';

function entry(
  modelId: string,
  reasoningEffort: ModelFallbackEntry['reasoningEffort'] = null,
): ModelFallbackEntry {
  return { modelId, reasoningEffort };
}

describe('model fallbacks', () => {
  it('normalizes known roles, aliases, and reasoning', () => {
    expect(
      normalizeModelFallbackConfig({
        enabled: true,
        roles: {
          coding: {
            modelId: ' anthropic/claude-sonnet-4 ',
            reasoningEffort: 'high',
          },
          unknown: { modelId: 'openai/gpt-5.4' },
        },
      }),
    ).toEqual({
      enabled: true,
      roles: {
        coding: [
          {
            modelId: 'anthropic/claude-sonnet-4',
            reasoningEffort: 'high',
          },
        ],
      },
    });
  });

  it.each([
    [{ name: 'ProviderAuthError', status: 401 }, 0, 'immediate'],
    [{ name: 'ProviderAuthError', status: 403 }, 0, 'immediate'],
    [{ name: 'ProviderModelNotFoundError', status: 404 }, 0, 'immediate'],
    [{ status: 429 }, MODEL_FALLBACK_PROVIDER_ERROR_RETRIES - 1, null],
    [{ status: 429 }, MODEL_FALLBACK_PROVIDER_ERROR_RETRIES, 'after_retries'],
    [{ status: 503 }, MODEL_FALLBACK_PROVIDER_ERROR_RETRIES, 'after_retries'],
    [
      {
        name: 'UnknownError',
        data: { message: 'Model not found: provider/model.' },
      },
      0,
      'immediate',
    ],
    [
      {
        name: 'UnknownError',
        data: {
          message:
            'ProviderModelNotFoundError: Model not found: provider/model',
        },
      },
      0,
      'immediate',
    ],
    [
      {
        name: 'UnknownError',
        data: { message: 'The tool said: Model not found: provider/model' },
      },
      0,
      null,
    ],
    [
      {
        name: 'APIError',
        data: { message: 'Model not found: provider/model' },
      },
      0,
      null,
    ],
    [{ name: 'ContextOverflowError' }, 99, null],
    [{ name: 'ContentFilterError' }, 99, null],
  ])('classifies %j after %i retries', (error, retriesUsed, expected) => {
    expect(classifyModelFallbackTrigger(error, { retriesUsed })).toBe(expected);
  });

  it('keeps HTML gateway 403 responses on the retry path', () => {
    const error = {
      name: 'ProviderAuthError',
      data: { statusCode: 403, responseBody: '<html>blocked</html>' },
    };
    expect(classifyModelFallbackTrigger(error, { retriesUsed: 0 })).toBeNull();
    expect(
      classifyModelFallbackTrigger(error, {
        retriesUsed: MODEL_FALLBACK_PROVIDER_ERROR_RETRIES,
      }),
    ).toBe('after_retries');
  });

  it('maps supported OpenCode agents to model roles', () => {
    expect(MODEL_FALLBACK_AGENT_ROLES).toEqual({
      visual: 'vision',
      judge: 'vision',
      advisor: 'planning',
      explore: 'explore',
    });
  });
});

describe('stored model fallback config', () => {
  it('returns a single saved fallback unchanged', () => {
    const stored = {
      enabled: true,
      roles: {
        coding: { modelId: MODEL_C, reasoningEffort: 'high' },
        helper: { modelId: MODEL_B, reasoningEffort: null },
      },
    };

    const config = normalizeModelFallbackConfig(stored);

    expect(config.roles).toEqual({
      coding: [entry(MODEL_C, 'high')],
      helper: [entry(MODEL_B)],
    });
    expect(
      JSON.parse(JSON.stringify(serializeModelFallbackConfig(config))),
    ).toEqual(stored);
  });

  it('keeps the first entry inline so a previous release can read it', () => {
    const config = {
      enabled: true,
      roles: {
        coding: [entry(MODEL_A, 'high'), entry(MODEL_B), entry(MODEL_C, 'low')],
      },
    };

    const stored = serializeModelFallbackConfig(config);

    expect(stored).toEqual({
      enabled: true,
      roles: {
        coding: {
          modelId: MODEL_A,
          reasoningEffort: 'high',
          next: [entry(MODEL_B), entry(MODEL_C, 'low')],
        },
      },
    });
    expect(normalizeModelFallbackConfig(stored)).toEqual(config);
  });

  it('accepts a list per role and omits roles without a usable entry', () => {
    const config = normalizeModelFallbackConfig({
      enabled: true,
      roles: {
        coding: [entry(MODEL_A), entry(MODEL_B, 'low')],
        helper: [],
        vision: [entry(DISABLED_MODEL)],
        explore: 'openai/gpt-5.4',
      },
    });

    expect(config.roles).toEqual({
      coding: [entry(MODEL_A), entry(MODEL_B, 'low')],
    });
    expect(
      serializeModelFallbackConfig({ enabled: false, roles: { helper: [] } }),
    ).toEqual({ enabled: false, roles: {} });
  });

  it('promotes the following entries when the inline one is unusable', () => {
    expect(
      normalizeModelFallbackConfig({
        enabled: true,
        roles: {
          coding: { ...entry(DISABLED_MODEL), next: [entry(MODEL_B, 'low')] },
          helper: { next: [entry(MODEL_C)] },
          vision: { ...entry(MODEL_A), next: 'bad' },
        },
      }).roles,
    ).toEqual({
      coding: [entry(MODEL_B, 'low')],
      helper: [entry(MODEL_C)],
      vision: [entry(MODEL_A)],
    });
  });
});

describe('normalizeModelFallbackEntries', () => {
  it('normalizes ids and reasoning and drops unusable entries', () => {
    expect(
      normalizeModelFallbackEntries([
        { modelId: ` ${MODEL_A} `, reasoningEffort: 'high' },
        null,
        'openai/gpt-5.4',
        { reasoningEffort: 'low' },
        { modelId: '  ' },
        { modelId: DISABLED_MODEL },
        { modelId: 'kimi-for-coding/k2p7', reasoningEffort: 'bogus' },
      ]),
    ).toEqual([
      entry(MODEL_A, 'high'),
      entry('kimi-for-coding/kimi-for-coding'),
    ]);
  });

  it('keeps the first of entries that name the same model', () => {
    expect(
      normalizeModelFallbackEntries([
        { modelId: 'kimi-for-coding/kimi-for-coding', reasoningEffort: 'low' },
        { modelId: MODEL_B },
        { modelId: 'kimi-for-coding/k2p7', reasoningEffort: 'high' },
      ]),
    ).toEqual([
      entry('kimi-for-coding/kimi-for-coding', 'low'),
      entry(MODEL_B),
    ]);
  });

  it('caps the list after dropping unusable entries', () => {
    const models = Array.from(
      { length: MAX_MODEL_FALLBACKS_PER_ROLE + 1 },
      (_, index) => entry(`openai/model-${index}`),
    );
    expect(
      normalizeModelFallbackEntries([entry(DISABLED_MODEL), ...models]),
    ).toEqual(models.slice(0, MAX_MODEL_FALLBACKS_PER_ROLE));
  });
});

describe('readModelFallbackChain', () => {
  const pair = {
    R_MODEL_FALLBACK: MODEL_B,
    R_MODEL_FALLBACK_REASONING_EFFORT: 'low',
  };

  it('prefers the serialized chain over the pair', () => {
    const chain = [entry(MODEL_B, 'high'), entry(MODEL_C)];
    expect(
      readModelFallbackChain(
        {
          ...pair,
          R_MODEL_FALLBACK_CHAIN: serializeModelFallbackChain(chain),
        },
        'coding',
      ),
    ).toEqual(chain);
  });

  it.each([
    ['absent', undefined],
    ['not JSON', '[{'],
    ['not an array', JSON.stringify(entry(MODEL_C))],
    ['empty', '[]'],
    ['without a usable entry', JSON.stringify([entry(DISABLED_MODEL), 1])],
  ])('uses the pair when the chain is %s', (_label, chain) => {
    expect(
      readModelFallbackChain(
        { ...pair, R_MODEL_FALLBACK_CHAIN: chain },
        'coding',
      ),
    ).toEqual([entry(MODEL_B, 'low')]);
  });

  it('only trims the pair model and ignores an invalid reasoning effort', () => {
    expect(
      readModelFallbackChain(
        {
          R_EXPLORE_MODEL_FALLBACK: ' kimi-for-coding/k2p7 ',
          R_EXPLORE_MODEL_FALLBACK_REASONING_EFFORT: 'bogus',
        },
        'explore',
      ),
    ).toEqual([entry('kimi-for-coding/k2p7')]);
  });

  it('returns an empty list when the role has no fallback', () => {
    expect(readModelFallbackChain(pair, 'planning')).toEqual([]);
    expect(readModelFallbackChain({ R_MODEL_FALLBACK: ' ' }, 'coding')).toEqual(
      [],
    );
  });
});

describe('resolveNextModelFallback', () => {
  const chain = [entry(MODEL_B, 'high'), entry(MODEL_C)];

  it.each([
    ['outside the list', MODEL_A, [], MODEL_B],
    ['after the first failure', MODEL_B, [MODEL_A], MODEL_C],
    ['after every model failed', MODEL_C, [MODEL_A, MODEL_B], null],
    ['starting on the first entry', MODEL_B, [], MODEL_C],
    ['wrapping from the last entry', MODEL_C, [], MODEL_B],
    ['exhausted after wrapping', MODEL_B, [MODEL_C], null],
    ['skipping an excluded head', MODEL_A, [MODEL_B], MODEL_C],
  ])('%s', (_label, active, excluded, expected) => {
    expect(
      resolveNextModelFallback(chain, active, excluded)?.modelId ?? null,
    ).toBe(expected);
  });

  it('returns the whole entry and accepts any iterable of exclusions', () => {
    expect(resolveNextModelFallback(chain, MODEL_A, new Set())).toEqual(
      chain[0],
    );
    expect(
      resolveNextModelFallback(chain, MODEL_A, new Set([MODEL_B]).values()),
    ).toEqual(chain[1]);
  });

  it('never returns the active model or an entry of an empty list', () => {
    expect(resolveNextModelFallback([entry(MODEL_B)], MODEL_B, [])).toBeNull();
    expect(resolveNextModelFallback([], MODEL_A, [])).toBeNull();
  });
});

describe('tried models text', () => {
  it('names distinct models in order when more than one was tried', () => {
    expect(formatTriedModelsText([])).toBe('');
    expect(formatTriedModelsText([MODEL_A, MODEL_A])).toBe('');
    expect(formatTriedModelsText([MODEL_A, MODEL_B, MODEL_A])).toBe(
      `Models tried: ${MODEL_A}, ${MODEL_B}.`,
    );
  });

  it.each([' ', '\n\n'])('strips the sentence after %j', (separator) => {
    const tried = formatTriedModelsText([MODEL_A, MODEL_B]);
    expect(stripTriedModelsText(`It failed.${separator}${tried}`)).toBe(
      'It failed.',
    );
    expect(
      stripTriedModelsText(`It failed.${separator}${tried}\n\nReply to retry.`),
    ).toBe('It failed.\n\nReply to retry.');
  });

  it('leaves text without the sentence unchanged', () => {
    expect(stripTriedModelsText('It failed.\n\nReply to retry.')).toBe(
      'It failed.\n\nReply to retry.',
    );
  });
});

describe('scrubDisabledModelsFromRoleEnv', () => {
  it('leaves roles without disabled models unchanged', () => {
    const env = {
      R_MODEL: MODEL_A,
      R_MODEL_FALLBACK: MODEL_B,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'bogus',
      R_MODEL_FALLBACK_CHAIN: 'not json',
      R_EXPLORE_MODEL_FALLBACK: 'kimi-for-coding/k2p7',
      UNRELATED: DISABLED_MODEL,
    };
    const before = { ...env };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual(before);
  });

  it('removes a disabled role model and keeps its fallback', () => {
    const env: Record<string, string> = {
      R_MODEL: DISABLED_MODEL,
      R_MODEL_FALLBACK: MODEL_B,
    };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual({ R_MODEL_FALLBACK: MODEL_B });
  });

  it('removes a disabled single fallback', () => {
    const env: Record<string, string> = {
      R_MODEL: MODEL_A,
      R_MODEL_FALLBACK: DISABLED_MODEL,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'high',
    };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual({ R_MODEL: MODEL_A });
  });

  it('promotes the next entry and its reasoning over a disabled first one', () => {
    const env: Record<string, string> = {
      R_MODEL_FALLBACK: DISABLED_MODEL,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'high',
      R_MODEL_FALLBACK_CHAIN: serializeModelFallbackChain([
        entry(DISABLED_MODEL, 'high'),
        entry(MODEL_B),
        entry(MODEL_C, 'low'),
      ]),
    };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual({
      R_MODEL_FALLBACK: MODEL_B,
      R_MODEL_FALLBACK_CHAIN: serializeModelFallbackChain([
        entry(MODEL_B),
        entry(MODEL_C, 'low'),
      ]),
    });
  });

  it('keeps only the pair when one entry remains', () => {
    const env: Record<string, string> = {
      R_MODEL_FALLBACK: MODEL_B,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'low',
      R_MODEL_FALLBACK_CHAIN: serializeModelFallbackChain([
        entry(MODEL_B, 'low'),
        entry(DISABLED_MODEL),
      ]),
    };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual({
      R_MODEL_FALLBACK: MODEL_B,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'low',
    });
  });

  it('removes the fallback when every entry is disabled', () => {
    const env: Record<string, string> = {
      R_MODEL_FALLBACK: DISABLED_MODEL,
      R_MODEL_FALLBACK_REASONING_EFFORT: 'low',
      R_MODEL_FALLBACK_CHAIN: serializeModelFallbackChain([
        entry(DISABLED_MODEL, 'low'),
        entry(`${DISABLED_MODEL}-mini`),
      ]),
    };
    scrubDisabledModelsFromRoleEnv(env);
    expect(env).toEqual({});
  });
});
