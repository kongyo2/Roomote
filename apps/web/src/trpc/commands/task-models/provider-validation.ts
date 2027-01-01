import type { NonTaskInferenceValidationFailureReason } from '@roomote/cloud-agents/server';
import { validateNonTaskInference } from '@roomote/cloud-agents/server';
import {
  resolveEffectiveDeploymentEnvVars,
  resolveEffectiveModelRuntimeEnv,
} from '@roomote/db/server';
import {
  CHATGPT_FAST_MODE_ENV_VAR_NAME,
  CHATGPT_OPENCODE_PROVIDER_ID,
  OPENCODE_AUTH_CONTENT_ENV_VAR_NAME,
  XAI_OPENCODE_PROVIDER_ID,
  collectSetupModelProviderCredentialValues,
  getSetupModelProviderEnvVarNames,
  isConfiguredEnvValue,
} from '@roomote/types';

export class InferenceProviderValidationError extends Error {
  constructor(
    readonly code: NonTaskInferenceValidationFailureReason,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'InferenceProviderValidationError';
  }
}

// Only failures that squarely indict the submitted credentials may block a
// save. Model access, rate limits, and unreachable endpoints also arise from
// catalog defaults the account legitimately lacks (Azure models are
// customer-named deployments) or from Roomote's own validation helper, and
// must not lock an operator out of connecting a working provider. An account
// out of credits or quota is not a credential problem either: operators add
// the key and top the account up in parallel, so that save goes through with
// a warning instead.
const BLOCKING_FAILURE_REASONS =
  new Set<NonTaskInferenceValidationFailureReason>(['invalid_credentials']);

/** A validation result that does not block the save but is worth showing. */
type InferenceProviderValidationWarning = {
  code: NonTaskInferenceValidationFailureReason;
  message: string;
};

type CollectCredentialParams = Parameters<
  typeof collectSetupModelProviderCredentialValues
>[0];

/**
 * Resolves the persisted deployment env once and collects the candidate
 * credential values a save would persist for the provider. `changedValues`
 * and `clearedPersistedEnvVarNames` describe what the save would actually
 * alter: UIs routinely resubmit unchanged fields (connection names, saved
 * keys echoed back from state), and those must not count as changes.
 */
export async function collectCandidateProviderCredentials(
  params: Omit<CollectCredentialParams, 'isEnvVarSatisfied'>,
): Promise<
  ReturnType<typeof collectSetupModelProviderCredentialValues> & {
    changedValues: Array<{ name: string; value: string }>;
    clearedPersistedEnvVarNames: string[];
    persistedEnv: Record<string, string>;
  }
> {
  const persistedEnv = await resolveEffectiveDeploymentEnvVars();
  const persistedEnvVarNameSet = new Set(Object.keys(persistedEnv));
  const collected = collectSetupModelProviderCredentialValues({
    ...params,
    isEnvVarSatisfied: (envVarName) =>
      persistedEnvVarNameSet.has(envVarName) ||
      isConfiguredEnvValue(process.env[envVarName]),
  });

  return {
    ...collected,
    changedValues: collected.values.filter(
      ({ name, value }) => persistedEnv[name] !== value,
    ),
    clearedPersistedEnvVarNames: collected.clearedEnvVarNames.filter((name) =>
      persistedEnvVarNameSet.has(name),
    ),
    persistedEnv,
  };
}

/**
 * Validates the effective provider configuration before it is persisted.
 * Persisted values the runtime env does not override fill in surrounding
 * context (regions, base URLs); submitted values are always the values
 * exercised, because they are exactly what the save will persist.
 *
 * Throws when the provider rejects the credentials. Returns a warning when
 * the save can proceed but the account cannot serve requests yet.
 */
export async function assertInferenceProviderConnection(params: {
  clearedEnvVarNames?: string[];
  credentialValues: Array<{ name: string; value: string }>;
  modelId: string;
  persistedEnv?: Record<string, string>;
  providerEnvVarNames: string[];
  providerLabel: string;
}): Promise<InferenceProviderValidationWarning | null> {
  const persistedEnv =
    params.persistedEnv ?? (await resolveEffectiveDeploymentEnvVars());
  const clearedEnvVarNames = new Set(params.clearedEnvVarNames ?? []);
  const allowedEnvVarNames = new Set([
    ...params.providerEnvVarNames,
    ...params.credentialValues.map(({ name }) => name),
    'R_MODEL_ENV_KEYS',
  ]);
  const candidateEnv: Record<string, string> = {};

  for (const [name, value] of Object.entries(persistedEnv)) {
    if (
      allowedEnvVarNames.has(name) &&
      !clearedEnvVarNames.has(name) &&
      !isConfiguredEnvValue(process.env[name])
    ) {
      candidateEnv[name] = value;
    }
  }

  // A runtime env var shadowing a submitted value must not exempt it from
  // validation: another service resolving the persisted value would receive
  // a credential that was never tested.
  for (const { name, value } of params.credentialValues) {
    candidateEnv[name] = value;
  }

  const result = await validateNonTaskInference({
    model: params.modelId,
    runtimeEnv: candidateEnv,
  });

  if (!result.success && BLOCKING_FAILURE_REASONS.has(result.reason)) {
    throw new InferenceProviderValidationError(
      result.reason,
      `${params.providerLabel}: ${result.message}`,
      result.retryable,
    );
  }

  if (!result.success && result.reason === 'insufficient_credits') {
    return buildInsufficientCreditsWarning(params.providerLabel);
  }

  return null;
}

function buildInsufficientCreditsWarning(
  providerLabel: string,
): InferenceProviderValidationWarning {
  return {
    code: 'insufficient_credits',
    message: `The ${providerLabel} account seems to be out of credits or quota. Add credits before using it.`,
  };
}

/**
 * The runtime env that authenticates one subscription model, and nothing
 * else: other providers' credentials never reach the validation helper.
 * Returns null when the provider has no usable authorization.
 */
async function resolveSubscriptionRuntimeEnv(
  modelId: string,
): Promise<Record<string, string> | null> {
  const env = await resolveEffectiveModelRuntimeEnv({
    runtimeEnv: { ...process.env, R_MODEL: modelId },
  });
  const openCodeProviderId = modelId.split('/')[0]!;

  // OpenCode's xAI provider takes the subscription's access token as a key.
  if (openCodeProviderId === XAI_OPENCODE_PROVIDER_ID) {
    return env.XAI_API_KEY ? { XAI_API_KEY: env.XAI_API_KEY } : null;
  }

  const authContent = JSON.parse(
    env[OPENCODE_AUTH_CONTENT_ENV_VAR_NAME] ?? '{}',
  ) as Record<string, unknown>;
  const auth = authContent[openCodeProviderId];
  if (!auth) return null;

  const fastMode = env[CHATGPT_FAST_MODE_ENV_VAR_NAME];
  return {
    [OPENCODE_AUTH_CONTENT_ENV_VAR_NAME]: JSON.stringify({
      [openCodeProviderId]: auth,
    }),
    ...(openCodeProviderId === CHATGPT_OPENCODE_PROVIDER_ID && fastMode
      ? { [CHATGPT_FAST_MODE_ENV_VAR_NAME]: fastMode }
      : {}),
  };
}

/**
 * Sends a test request through an account connected by OAuth (ChatGPT, GitHub
 * Copilot, or Grok): completing the sign-in does not prove the account can
 * serve the model.
 *
 * Throws when the account is rejected or has no usable authorization. Returns
 * a warning for any other failure that would repeat, such as a model the plan
 * lacks. A failure that may pass, including one of the helper itself, is not
 * held against the account.
 */
export async function validateConnectedSubscriptionProvider(params: {
  modelId: string;
  providerLabel: string;
}): Promise<InferenceProviderValidationWarning | null> {
  const { modelId, providerLabel } = params;
  const runtimeEnv = await resolveSubscriptionRuntimeEnv(modelId);
  if (!runtimeEnv) {
    throw new Error(
      `Could not use your ${providerLabel} account. Reconnect it, or try again in a moment.`,
    );
  }

  const result = await validateNonTaskInference({ model: modelId, runtimeEnv });
  if (result.success) return null;

  if (BLOCKING_FAILURE_REASONS.has(result.reason)) {
    throw new InferenceProviderValidationError(
      result.reason,
      `${providerLabel}: ${result.message}`,
      result.retryable,
    );
  }
  if (result.retryable) return null;
  if (result.reason === 'insufficient_credits') {
    return buildInsufficientCreditsWarning(providerLabel);
  }
  return {
    code: result.reason,
    message: `${providerLabel} is connected, but a test request with ${modelId} failed: ${result.message} You can choose another model in Settings > Models.`,
  };
}

/**
 * Pre-save credential validation shared by the setup wizard and the Models
 * settings page: collect the candidate credentials once, skip the live check
 * when the save changes nothing, and qualify the rest through the non-task
 * inference canary. Resolves with a non-blocking warning, if any.
 */
export async function validateSetupModelProviderCredentials(
  params: Omit<CollectCredentialParams, 'isEnvVarSatisfied'> & {
    modelId: string;
  },
): Promise<InferenceProviderValidationWarning | null> {
  const { modelId, ...collectParams } = params;
  const {
    values,
    clearedEnvVarNames,
    changedValues,
    clearedPersistedEnvVarNames,
    persistedEnv,
  } = await collectCandidateProviderCredentials(collectParams);

  // An unchanged save must not depend on the provider being reachable right
  // now; only a value that differs from what is persisted, or a clear that
  // removes a persisted value, needs qualification.
  if (changedValues.length === 0 && clearedPersistedEnvVarNames.length === 0) {
    return null;
  }

  return assertInferenceProviderConnection({
    providerLabel: params.provider.label,
    providerEnvVarNames: getSetupModelProviderEnvVarNames(params.provider),
    modelId,
    credentialValues: values,
    clearedEnvVarNames,
    persistedEnv,
  });
}
