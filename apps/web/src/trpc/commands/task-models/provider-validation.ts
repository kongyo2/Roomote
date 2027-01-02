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

const BLOCKING_FAILURE_REASONS =
  new Set<NonTaskInferenceValidationFailureReason>(['invalid_credentials']);

type InferenceProviderValidationWarning = {
  code: NonTaskInferenceValidationFailureReason;
  message: string;
};

type CollectCredentialParams = Parameters<
  typeof collectSetupModelProviderCredentialValues
>[0];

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

async function resolveSubscriptionRuntimeEnv(
  modelId: string,
): Promise<Record<string, string> | null> {
  const env = await resolveEffectiveModelRuntimeEnv({
    runtimeEnv: { ...process.env, R_MODEL: modelId },
  });
  const openCodeProviderId = modelId.split('/')[0]!;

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
