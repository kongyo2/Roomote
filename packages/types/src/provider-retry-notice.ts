import { asBoolean, asFiniteNumber, asRecord, asString } from './primitives';
import { isReasoningEffort, type ReasoningEffort } from './task-runs';
import { TASK_MODEL_ROLES, type TaskModelRole } from './model-provider-config';
import {
  MAX_MODEL_FALLBACKS_PER_ROLE,
  type ModelFallbackTrigger,
} from './model-fallbacks';

export const PROVIDER_RETRY_NOTICE_PAYLOAD_KEY = 'providerRetryNotice' as const;
export const TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY =
  'terminalProviderError' as const;
export const MODEL_FALLBACK_NOTICE_PAYLOAD_KEY = 'modelFallbackNotice' as const;
export const SUBAGENT_MODELS_FAILED_PAYLOAD_KEY =
  'subagentModelsFailed' as const;

export type ModelFallbackNotice = {
  role: TaskModelRole;
  trigger: ModelFallbackTrigger;
  fromProvider: string;
  fromModelId: string;
  errorSummary: string;
  toProvider: string;
  toModelId: string;
  toReasoningEffort: ReasoningEffort | null;
};

export function parseModelFallbackNotice(
  value: unknown,
): ModelFallbackNotice | null {
  const record = asRecord(value);
  const role = asString(record?.role);
  const trigger = asString(record?.trigger);
  const fromProvider = asString(record?.fromProvider)?.trim();
  const fromModelId = asString(record?.fromModelId)?.trim();
  const errorSummary = asString(record?.errorSummary)?.trim();
  const toProvider = asString(record?.toProvider)?.trim();
  const toModelId = asString(record?.toModelId)?.trim();
  if (
    !role ||
    !TASK_MODEL_ROLES.includes(role as TaskModelRole) ||
    (trigger !== 'immediate' && trigger !== 'after_retries') ||
    !fromProvider ||
    !fromModelId ||
    !errorSummary ||
    !toProvider ||
    !toModelId
  )
    return null;
  return {
    role: role as TaskModelRole,
    trigger,
    fromProvider,
    fromModelId,
    errorSummary,
    toProvider,
    toModelId,
    toReasoningEffort: isReasoningEffort(record?.toReasoningEffort)
      ? record.toReasoningEffort
      : null,
  };
}

export function getModelFallbackNoticeFromMessageData(
  data: Record<string, unknown> | null | undefined,
): ModelFallbackNotice | null {
  return data
    ? parseModelFallbackNotice(data[MODEL_FALLBACK_NOTICE_PAYLOAD_KEY])
    : null;
}

export type TerminalProviderError = {
  errorSummary: string;
  modelsTried?: string[];
};

export type ProviderRetryNoticeKind =
  | 'provider_error'
  | 'policy_refusal'
  | 'rate_limit'
  | 'opencode_retry';

export type ProviderRetryNotice = {
  kind: ProviderRetryNoticeKind;
  attemptNumber: number;
  maxAttempts: number;
  showAttempt?: boolean;
  delayMs?: number;
  retryAtMs?: number;
  errorSummary?: string;
};

export function isProviderRetryNoticeKind(
  value: unknown,
): value is ProviderRetryNoticeKind {
  return (
    value === 'provider_error' ||
    value === 'policy_refusal' ||
    value === 'rate_limit' ||
    value === 'opencode_retry'
  );
}

export function parseProviderRetryNotice(
  value: unknown,
): ProviderRetryNotice | null {
  const record = asRecord(value);

  if (!record || !isProviderRetryNoticeKind(record.kind)) {
    return null;
  }

  const attemptNumber = asFiniteNumber(record.attemptNumber);
  const maxAttempts = asFiniteNumber(record.maxAttempts);

  if (
    attemptNumber === undefined ||
    maxAttempts === undefined ||
    attemptNumber < 1 ||
    maxAttempts < 1
  ) {
    return null;
  }

  const delayMs = asFiniteNumber(record.delayMs);
  const retryAtMs = asFiniteNumber(record.retryAtMs);
  const errorSummary = asString(record.errorSummary)?.trim();
  const showAttempt = asBoolean(record.showAttempt);

  return {
    kind: record.kind,
    attemptNumber: Math.trunc(attemptNumber),
    maxAttempts: Math.trunc(maxAttempts),
    ...(showAttempt === false ? { showAttempt: false } : {}),
    ...(delayMs !== undefined && delayMs >= 0
      ? { delayMs: Math.trunc(delayMs) }
      : {}),
    ...(retryAtMs !== undefined && retryAtMs > 0
      ? { retryAtMs: Math.trunc(retryAtMs) }
      : {}),
    ...(errorSummary && errorSummary.length > 0 ? { errorSummary } : {}),
  };
}

export function getProviderRetryNoticeFromMessageData(
  data: Record<string, unknown> | null | undefined,
): ProviderRetryNotice | null {
  if (!data) {
    return null;
  }

  return parseProviderRetryNotice(data[PROVIDER_RETRY_NOTICE_PAYLOAD_KEY]);
}

function parseModelsTried(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((modelId) => asString(modelId)?.trim() || [])
    .slice(0, MAX_MODEL_FALLBACKS_PER_ROLE + 1);
}

export function parseTerminalProviderError(
  value: unknown,
): TerminalProviderError | null {
  const record = asRecord(value);
  const errorSummary = asString(record?.errorSummary)?.trim();

  if (!errorSummary) {
    return null;
  }

  const modelsTried = parseModelsTried(record?.modelsTried);

  return {
    errorSummary,
    ...(modelsTried.length > 0 ? { modelsTried } : {}),
  };
}

export function getTerminalProviderErrorFromMessageData(
  data: Record<string, unknown> | null | undefined,
): TerminalProviderError | null {
  if (!data) {
    return null;
  }

  return parseTerminalProviderError(data[TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY]);
}

export type SubagentModelsFailed = {
  agentType: string;
  errorSummary: string;
  modelsTried: string[];
};

export function parseSubagentModelsFailed(
  value: unknown,
): SubagentModelsFailed | null {
  const record = asRecord(value);
  const agentType = asString(record?.agentType)?.trim();
  const errorSummary = asString(record?.errorSummary)?.trim();
  const modelsTried = parseModelsTried(record?.modelsTried);

  if (!agentType || !errorSummary || modelsTried.length < 2) {
    return null;
  }

  return { agentType, errorSummary, modelsTried };
}

export function getSubagentModelsFailedFromMessageData(
  data: Record<string, unknown> | null | undefined,
): SubagentModelsFailed | null {
  return data
    ? parseSubagentModelsFailed(data[SUBAGENT_MODELS_FAILED_PAYLOAD_KEY])
    : null;
}
