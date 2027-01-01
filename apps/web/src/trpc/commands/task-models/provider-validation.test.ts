const {
  mockResolveEffectiveDeploymentEnvVars,
  mockResolveEffectiveModelRuntimeEnv,
  mockValidateNonTaskInference,
} = vi.hoisted(() => ({
  mockResolveEffectiveDeploymentEnvVars: vi.fn(),
  mockResolveEffectiveModelRuntimeEnv: vi.fn(),
  mockValidateNonTaskInference: vi.fn(),
}));

vi.mock('@roomote/db/server', () => ({
  resolveEffectiveDeploymentEnvVars: mockResolveEffectiveDeploymentEnvVars,
  resolveEffectiveModelRuntimeEnv: mockResolveEffectiveModelRuntimeEnv,
}));

vi.mock('@roomote/cloud-agents/server', () => ({
  validateNonTaskInference: mockValidateNonTaskInference,
}));

import { getSetupModelProvider } from '@roomote/types';

import {
  assertInferenceProviderConnection,
  InferenceProviderValidationError,
  validateConnectedSubscriptionProvider,
  validateSetupModelProviderCredentials,
} from './provider-validation';

describe('assertInferenceProviderConnection', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.ANTHROPIC_API_KEY;
    mockResolveEffectiveDeploymentEnvVars.mockResolvedValue({
      ANTHROPIC_API_KEY: 'saved-key',
      AWS_REGION: 'us-east-1',
    });
    mockValidateNonTaskInference.mockResolvedValue({
      success: true,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      model: 'anthropic/claude-sonnet-5',
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('overlays submitted credentials without persisting them first', async () => {
    await assertInferenceProviderConnection({
      providerLabel: 'Anthropic',
      providerEnvVarNames: ['ANTHROPIC_API_KEY'],
      modelId: 'anthropic/claude-sonnet-5',
      credentialValues: [{ name: 'ANTHROPIC_API_KEY', value: 'candidate-key' }],
    });

    expect(mockValidateNonTaskInference).toHaveBeenCalledWith({
      model: 'anthropic/claude-sonnet-5',
      runtimeEnv: {
        ANTHROPIC_API_KEY: 'candidate-key',
      },
    });
  });

  it('still validates the submitted credential when a runtime env var shadows it', async () => {
    process.env.ANTHROPIC_API_KEY = 'runtime-key';

    await assertInferenceProviderConnection({
      providerLabel: 'Anthropic',
      providerEnvVarNames: ['ANTHROPIC_API_KEY'],
      modelId: 'anthropic/claude-sonnet-5',
      credentialValues: [{ name: 'ANTHROPIC_API_KEY', value: 'candidate-key' }],
    });

    // The submitted value is what the save persists, so it is the value
    // exercised even though this process would resolve the runtime key.
    expect(mockValidateNonTaskInference).toHaveBeenCalledWith({
      model: 'anthropic/claude-sonnet-5',
      runtimeEnv: { ANTHROPIC_API_KEY: 'candidate-key' },
    });
  });

  it('does not block the save on failures that do not indict the credentials', async () => {
    mockValidateNonTaskInference.mockResolvedValue({
      success: false,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      message: 'The selected model is unavailable with these credentials.',
      model: 'anthropic/claude-sonnet-5',
      reason: 'model_unavailable',
      retryable: false,
    });

    await expect(
      assertInferenceProviderConnection({
        providerLabel: 'Anthropic',
        providerEnvVarNames: ['ANTHROPIC_API_KEY'],
        modelId: 'anthropic/claude-sonnet-5',
        credentialValues: [
          { name: 'ANTHROPIC_API_KEY', value: 'candidate-key' },
        ],
      }),
    ).resolves.toBeNull();
  });

  it('saves a key whose account is out of credits and returns a warning instead', async () => {
    // Operators add the provider and top the account up in parallel, so an
    // exhausted account must not block the save the way a bad key does.
    mockValidateNonTaskInference.mockResolvedValue({
      success: false,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      message:
        'The inference provider account does not have enough credits or quota.',
      model: 'anthropic/claude-sonnet-5',
      reason: 'insufficient_credits',
      retryable: false,
    });

    await expect(
      assertInferenceProviderConnection({
        providerLabel: 'Anthropic',
        providerEnvVarNames: ['ANTHROPIC_API_KEY'],
        modelId: 'anthropic/claude-sonnet-5',
        credentialValues: [
          { name: 'ANTHROPIC_API_KEY', value: 'candidate-key' },
        ],
      }),
    ).resolves.toEqual({
      code: 'insufficient_credits',
      message:
        'The Anthropic account seems to be out of credits or quota. Add credits before using it.',
    });
  });

  it('throws only the sanitized provider failure', async () => {
    mockValidateNonTaskInference.mockResolvedValue({
      success: false,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      message: 'The inference provider rejected these credentials.',
      model: 'anthropic/claude-sonnet-5',
      reason: 'invalid_credentials',
      retryable: false,
    });

    await expect(
      assertInferenceProviderConnection({
        providerLabel: 'Anthropic',
        providerEnvVarNames: ['ANTHROPIC_API_KEY'],
        modelId: 'anthropic/claude-sonnet-5',
        credentialValues: [
          { name: 'ANTHROPIC_API_KEY', value: 'candidate-key' },
        ],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<InferenceProviderValidationError>>({
        code: 'invalid_credentials',
        message:
          'Anthropic: The inference provider rejected these credentials.',
        retryable: false,
      }),
    );
  });
});

describe('validateSetupModelProviderCredentials', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.ANTHROPIC_API_KEY;
    mockResolveEffectiveDeploymentEnvVars.mockResolvedValue({
      ANTHROPIC_API_KEY: 'saved-key',
    });
    mockValidateNonTaskInference.mockResolvedValue({
      success: true,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      model: 'anthropic/claude-sonnet-5',
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('skips the live check when the save changes no credentials', async () => {
    await validateSetupModelProviderCredentials({
      provider: getSetupModelProvider('anthropic'),
      action: 'save it',
      modelId: 'anthropic/claude-sonnet-5',
    });

    expect(mockValidateNonTaskInference).not.toHaveBeenCalled();
  });

  it('skips the live check when the UI resubmits the persisted value unchanged', async () => {
    await validateSetupModelProviderCredentials({
      provider: getSetupModelProvider('anthropic'),
      apiKey: 'saved-key',
      action: 'save it',
      modelId: 'anthropic/claude-sonnet-5',
    });

    expect(mockValidateNonTaskInference).not.toHaveBeenCalled();
  });

  it('validates a submitted credential once against the persisted env', async () => {
    await validateSetupModelProviderCredentials({
      provider: getSetupModelProvider('anthropic'),
      apiKey: 'candidate-key',
      action: 'save it',
      modelId: 'anthropic/claude-sonnet-5',
    });

    expect(mockResolveEffectiveDeploymentEnvVars).toHaveBeenCalledTimes(1);
    expect(mockValidateNonTaskInference).toHaveBeenCalledWith({
      model: 'anthropic/claude-sonnet-5',
      runtimeEnv: { ANTHROPIC_API_KEY: 'candidate-key' },
    });
  });

  it('passes an out-of-credits warning through without blocking', async () => {
    mockValidateNonTaskInference.mockResolvedValue({
      success: false,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      message:
        'The inference provider account does not have enough credits or quota.',
      model: 'anthropic/claude-sonnet-5',
      reason: 'insufficient_credits',
      retryable: false,
    });

    await expect(
      validateSetupModelProviderCredentials({
        provider: getSetupModelProvider('anthropic'),
        apiKey: 'candidate-key',
        action: 'save it',
        modelId: 'anthropic/claude-sonnet-5',
      }),
    ).resolves.toMatchObject({ code: 'insufficient_credits' });
  });
});

describe('validateConnectedSubscriptionProvider', () => {
  const openai = {
    type: 'oauth',
    access: 'gpt-access',
    refresh: 'gpt-refresh',
  };
  const copilot = { type: 'oauth', access: 'gh-access', refresh: 'gh-refresh' };
  const subscriptions = [
    {
      providerLabel: 'ChatGPT (subscription)',
      modelId: 'openai/gpt-5.6-luna',
      runtimeEnv: {
        OPENCODE_AUTH_CONTENT: JSON.stringify({ openai }),
        R_CHATGPT_FAST_MODE: '1',
      },
    },
    {
      providerLabel: 'GitHub Copilot',
      modelId: 'github-copilot/gpt-5.6-luna',
      runtimeEnv: {
        OPENCODE_AUTH_CONTENT: JSON.stringify({ 'github-copilot': copilot }),
      },
    },
    {
      providerLabel: 'xAI (Grok subscription)',
      modelId: 'xai/grok-4.7',
      runtimeEnv: { XAI_API_KEY: 'xai-access' },
    },
  ];
  const failWith = (reason: string, retryable: boolean) =>
    mockValidateNonTaskInference.mockResolvedValue({
      success: false,
      checkedAt: '2026-08-13T12:00:00.000Z',
      latencyMs: 25,
      message: 'The inference provider rejected the request.',
      model: 'model',
      reason,
      retryable,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openai/gpt-5.6-luna',
      ANTHROPIC_API_KEY: 'other-key',
      OPENAI_API_KEY: 'byok-key',
      XAI_API_KEY: 'xai-access',
      R_CHATGPT_FAST_MODE: '1',
      OPENCODE_AUTH_CONTENT: JSON.stringify({
        openai,
        'github-copilot': copilot,
      }),
    });
    mockValidateNonTaskInference.mockResolvedValue({ success: true });
  });

  describe.each(subscriptions)('$providerLabel', (subscription) => {
    const { providerLabel, modelId, runtimeEnv } = subscription;
    const validate = () =>
      validateConnectedSubscriptionProvider({ providerLabel, modelId });

    it("tests the model with only this provider's authorization", async () => {
      await expect(validate()).resolves.toBeNull();

      expect(mockResolveEffectiveModelRuntimeEnv).toHaveBeenCalledWith({
        runtimeEnv: expect.objectContaining({ R_MODEL: modelId }),
      });
      expect(mockValidateNonTaskInference).toHaveBeenCalledExactlyOnceWith({
        model: modelId,
        runtimeEnv,
      });
    });

    it('rejects an account the provider does not accept', async () => {
      failWith('invalid_credentials', false);

      await expect(validate()).rejects.toMatchObject({
        name: 'InferenceProviderValidationError',
        code: 'invalid_credentials',
        message: `${providerLabel}: The inference provider rejected the request.`,
      });
    });

    it.each(['provider_error', 'model_unavailable'])(
      'warns about a permanent %s failure',
      async (reason) => {
        failWith(reason, false);

        await expect(validate()).resolves.toEqual({
          code: reason,
          message: `${providerLabel} is connected, but a test request with ${modelId} failed: The inference provider rejected the request. You can choose another model in Settings > Models.`,
        });
      },
    );

    it('warns about exhausted credits', async () => {
      failWith('insufficient_credits', false);

      await expect(validate()).resolves.toEqual({
        code: 'insufficient_credits',
        message: `The ${providerLabel} account seems to be out of credits or quota. Add credits before using it.`,
      });
    });

    it('ignores a failure another attempt could recover', async () => {
      failWith('timeout', true);

      await expect(validate()).resolves.toBeNull();
    });

    it('asks to reconnect when no authorization is available', async () => {
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        OPENAI_API_KEY: 'byok-key',
      });

      await expect(validate()).rejects.toThrow(
        `Could not use your ${providerLabel} account. Reconnect it, or try again in a moment.`,
      );
      expect(mockValidateNonTaskInference).not.toHaveBeenCalled();
    });
  });
});
