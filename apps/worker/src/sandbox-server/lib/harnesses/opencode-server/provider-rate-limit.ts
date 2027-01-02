import {
  INFERENCE_PROVIDER_MAX_RETRIES,
  INFERENCE_PROVIDER_RATE_LIMIT_BASE_DELAY_MS,
  INFERENCE_PROVIDER_RATE_LIMIT_MAX_DELAY_MS,
  asRecord,
  isInferenceCreditsExhaustedError,
  resolveInferenceProviderRetryDelayMs,
} from '@roomote/types';

import {
  collectProviderErrorValues,
  extractProviderErrorHttpStatus,
} from './provider-error-recovery';

export const DEFAULT_OPENCODE_RATE_LIMIT_MAX_RETRIES =
  INFERENCE_PROVIDER_MAX_RETRIES;

export const DEFAULT_OPENCODE_RATE_LIMIT_BASE_DELAY_MS =
  INFERENCE_PROVIDER_RATE_LIMIT_BASE_DELAY_MS;

export const DEFAULT_OPENCODE_RATE_LIMIT_MAX_DELAY_MS =
  INFERENCE_PROVIDER_RATE_LIMIT_MAX_DELAY_MS;

export const OPENCODE_RATE_LIMIT_RETRY_PROMPT_TEXT = [
  'Continue. The previous model request failed due to a temporary provider rate limit and was automatically retried.',
  'Resume from where you left off without restating the rate-limit error.',
].join(' ');

export function isOpenCodeProviderRateLimitError(error: unknown): boolean {
  const values = collectProviderErrorValues(error);

  if (values.some((value) => asRecord(value)?.isRetryable === false)) {
    return false;
  }

  if (isInferenceCreditsExhaustedError(error)) {
    return false;
  }

  return extractProviderErrorHttpStatus(values) === 429;
}

export function resolveOpenCodeRateLimitRetryDelayMs(options: {
  error: unknown;
  attemptNumber: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}): number {
  return resolveInferenceProviderRetryDelayMs({
    error: options.error,
    attemptNumber: options.attemptNumber,
    rateLimited: true,
    baseDelayMs: options.baseDelayMs,
    maxDelayMs: options.maxDelayMs,
  });
}

export function formatOpenCodeRateLimitRetryNoticeText(options: {
  attemptNumber: number;
  maxAttempts: number;
  delayMs: number;
  errorSummary?: string;
}): string {
  const seconds = Math.max(1, Math.round(options.delayMs / 1000));
  const errorSummary = options.errorSummary?.trim();
  const headline = errorSummary
    ? `Provider rate limit: ${errorSummary}`
    : 'Provider rate limit hit';
  const attempt = `attempt ${options.attemptNumber}/${options.maxAttempts}`;

  return `${headline}\n\nRetrying in ${seconds}s (${attempt}).`;
}
