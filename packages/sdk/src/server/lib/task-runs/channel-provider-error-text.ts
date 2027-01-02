import { redactSecrets } from '@roomote/communication/redact-secrets';
import {
  MODEL_FALLBACK_AGENT_ROLES,
  TASK_MODEL_ROLE_DISPLAY_NAMES,
  type ModelFallbackNotice,
  type TaskModelRole,
  formatTriedModelsText,
} from '@roomote/types';

const CHANNEL_PROVIDER_ERROR_MAX_CHARS = 300;
const CHANNEL_PROVIDER_ERROR_PATTERN =
  /^The provider returned an error(?: \([A-Za-z][A-Za-z0-9_-]*\))?: .+$/;
/** The text of `formatInferenceCreditsExhaustedMessage`. */
const CHANNEL_CREDITS_ERROR_PATTERN =
  /^You seem to have run out of credits for .+\. Choose another provider\/model or reset your subscription to continue\.$/;
const UNSAFE_CHANNEL_ERROR_PATTERN =
  /\r|\n|https?:\/\/|\b(?:api[_ -]?key|token|authorization|password|secret)\s*(?:=|:)\s*\S+|\bBearer\s+\S+|\b(?:stack|traceback)\b/i;
/** An `@` may introduce a region or version suffix, but never a mention. */
const CHANNEL_MODEL_ID_PATTERN =
  /^(?:[A-Za-z0-9._:/-]|(?<=[A-Za-z0-9])@(?!everyone|here|channel))+$/;
const SUBAGENT_FALLBACK_ROLES: ReadonlySet<TaskModelRole> = new Set(
  Object.values(MODEL_FALLBACK_AGENT_ROLES),
);

/**
 * Gate arbitrary run/turn error text down to the narrow shape that is safe to
 * echo into a customer chat surface: a single-line "The provider returned an
 * error: ..." summary or Roomote's own out-of-credits message, short enough to
 * read inline, with no URLs, credentials, or stack traces. Anything else is
 * dropped so the chat message falls back to generic copy while the full text
 * stays in the task transcript and run row.
 *
 * Shared by terminal run failures (`finishRun`) and per-turn provider errors
 * so both surfaces apply exactly the same redaction rules.
 */
export function formatChannelProviderError(
  error?: string | null,
): string | undefined {
  const message = error?.trim();

  if (
    !message ||
    message.length > CHANNEL_PROVIDER_ERROR_MAX_CHARS ||
    !(
      CHANNEL_PROVIDER_ERROR_PATTERN.test(message) ||
      CHANNEL_CREDITS_ERROR_PATTERN.test(message)
    ) ||
    UNSAFE_CHANNEL_ERROR_PATTERN.test(message)
  ) {
    return undefined;
  }

  return redactSecrets(message);
}

/**
 * Name the tried models after an error that may already be shown. The list is
 * left out rather than the error when it is not safe to echo.
 */
export function appendTriedModels(
  error: string,
  modelsTried: readonly string[] = [],
): string {
  const text = formatTriedModelsText(modelsTried);

  if (!text || UNSAFE_CHANNEL_ERROR_PATTERN.test(text)) {
    return error;
  }

  const sentence = /[.!?]$/.test(error) ? error : `${error}.`;
  return `${sentence} ${redactSecrets(text)}`;
}

/**
 * Announce a model switch without any provider-written text. The model ID is
 * left out when it is not safe to echo.
 */
export function formatChannelModelFallbackNotice({
  role,
  toModelId,
}: Pick<ModelFallbackNotice, 'role' | 'toModelId'>): string {
  const canNameModel =
    CHANNEL_MODEL_ID_PATTERN.test(toModelId) &&
    !UNSAFE_CHANNEL_ERROR_PATTERN.test(toModelId) &&
    redactSecrets(toModelId) === toModelId;
  const switched = SUBAGENT_FALLBACK_ROLES.has(role)
    ? `Switching the ${TASK_MODEL_ROLE_DISPLAY_NAMES[role]} subagent to a fallback model after its provider failed.`
    : 'Switching to a fallback model after the active provider failed.';

  return `${switched} ${canNameModel ? `Continuing with ${toModelId}.` : 'Continuing the task.'}`;
}

export function escapeSlackMrkdwnText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
