import { isInferenceCreditsExhaustedError } from './inference-credits-exhaustion';
import {
  TASK_MODEL_ROLES,
  TASK_MODEL_ROLE_DESCRIPTORS,
  type ModelFallbackRuntime,
  type TaskModelRole,
} from './model-provider-config';
import { asFiniteNumber, asRecord, asString } from './primitives';
import { isReasoningEffort, type ReasoningEffort } from './task-runs';
import {
  isTaskModelIdDisabled,
  normalizeTaskModelId,
  resolveTaskModelIdAlias,
} from './task-models';

export const MAX_MODEL_FALLBACKS_PER_ROLE = 5;

export type ModelFallbackEntry = {
  modelId: string;
  reasoningEffort: ReasoningEffort | null;
};

export type ModelFallbackConfig = {
  enabled: boolean;
  /** Ordered fallbacks per role. A role without fallbacks is omitted. */
  roles: Partial<Record<TaskModelRole, ModelFallbackEntry[]>>;
};

/**
 * Persisted form of `ModelFallbackConfig`. The first fallback stays inline so
 * that the previous release, which ignores `next`, can read it after a
 * rollback.
 */
export type StoredModelFallbackConfig = {
  enabled: boolean;
  roles: Partial<
    Record<TaskModelRole, ModelFallbackEntry & { next?: ModelFallbackEntry[] }>
  >;
};

export type ModelFallbackTrigger = 'immediate' | 'after_retries';

export const MODEL_FALLBACK_PROVIDER_ERROR_RETRIES = 3;

export const MODEL_FALLBACK_AGENT_ROLES = {
  visual: 'vision',
  judge: 'vision',
  advisor: 'planning',
  explore: 'explore',
} as const satisfies Record<string, TaskModelRole>;

export const MODEL_FALLBACK_RUNTIME_COVERAGE = {
  harness: 'enforced',
  subagent: 'enforced',
  fast: 'enforced',
  'control-plane': 'enforced',
  'opencode-internal': 'not-observable',
} as const satisfies Record<
  ModelFallbackRuntime,
  'enforced' | 'not-observable'
>;

type ModelFallbackEnv = Record<string, string | undefined>;

function resolveFallbackModelId(raw: unknown): string | null {
  const modelId = asString(asRecord(raw)?.modelId)?.trim();
  return modelId
    ? resolveTaskModelIdAlias(normalizeTaskModelId(modelId))
    : null;
}

/** Normalizes an ordered fallback list and drops entries that cannot be used. */
export function normalizeModelFallbackEntries(
  raw: unknown[],
): ModelFallbackEntry[] {
  const entries = new Map<string, ModelFallbackEntry>();

  for (const rawEntry of raw) {
    const modelId = resolveFallbackModelId(rawEntry);
    if (!modelId || isTaskModelIdDisabled(modelId) || entries.has(modelId)) {
      continue;
    }

    const reasoningEffort = asRecord(rawEntry)?.reasoningEffort;
    entries.set(modelId, {
      modelId,
      reasoningEffort: isReasoningEffort(reasoningEffort)
        ? reasoningEffort
        : null,
    });
    if (entries.size === MAX_MODEL_FALLBACKS_PER_ROLE) break;
  }

  return [...entries.values()];
}

function listRawFallbackEntries(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const next = asRecord(raw)?.next;
  return [raw, ...(Array.isArray(next) ? next : [])];
}

/** Reads the persisted form, a list per role, or a single entry per role. */
export function normalizeModelFallbackConfig(
  raw: unknown,
): ModelFallbackConfig {
  const record = asRecord(raw);
  const rawRoles = asRecord(record?.roles);
  const roles: ModelFallbackConfig['roles'] = {};

  for (const role of TASK_MODEL_ROLES) {
    const entries = normalizeModelFallbackEntries(
      listRawFallbackEntries(rawRoles?.[role]),
    );
    if (entries.length > 0) roles[role] = entries;
  }

  return { enabled: record?.enabled === true, roles };
}

export function serializeModelFallbackConfig(
  config: ModelFallbackConfig,
): StoredModelFallbackConfig {
  const roles: StoredModelFallbackConfig['roles'] = {};

  for (const role of TASK_MODEL_ROLES) {
    const [first, ...next] = config.roles[role] ?? [];
    if (first) roles[role] = next.length > 0 ? { ...first, next } : first;
  }

  return { enabled: config.enabled, roles };
}

/** Encodes a fallback list for a role's `fallbackChainEnvVar`. */
export function serializeModelFallbackChain(
  entries: readonly ModelFallbackEntry[],
): string {
  return JSON.stringify(
    entries.map(({ modelId, reasoningEffort }) => ({
      modelId,
      reasoningEffort,
    })),
  );
}

function parseModelFallbackChain(value: string | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Reads a role's ordered fallbacks from its runtime environment. The fallback
 * model and reasoning variables describe the whole list when the chain
 * variable is missing or unusable.
 */
export function readModelFallbackChain(
  env: ModelFallbackEnv,
  role: TaskModelRole,
): ModelFallbackEntry[] {
  const descriptor = TASK_MODEL_ROLE_DESCRIPTORS[role];
  const chain = normalizeModelFallbackEntries(
    parseModelFallbackChain(env[descriptor.fallbackChainEnvVar]),
  );
  if (chain.length > 0) return chain;

  const modelId = env[descriptor.fallbackModelEnvVar]?.trim();
  if (!modelId) return [];
  const reasoningEffort = env[descriptor.fallbackReasoningEnvVar];
  return [
    {
      modelId,
      reasoningEffort: isReasoningEffort(reasoningEffort)
        ? reasoningEffort
        : null,
    },
  ];
}

/**
 * Picks the fallback to try after `activeModelId`: the entries that follow it,
 * then the ones before it. A model outside the list starts at the first entry.
 */
export function resolveNextModelFallback(
  chain: readonly ModelFallbackEntry[],
  activeModelId: string,
  excluded: Iterable<string>,
): ModelFallbackEntry | null {
  const unavailable = new Set(excluded).add(activeModelId);
  // `findIndex` returns -1 for a model outside the list, so this is the head.
  const start = chain.findIndex((entry) => entry.modelId === activeModelId) + 1;
  return (
    [...chain.slice(start), ...chain.slice(0, start)].find(
      (entry) => !unavailable.has(entry.modelId),
    ) ?? null
  );
}

/** Names the models a request used, or returns '' when it used only one. */
export function formatTriedModelsText(modelIds: Iterable<string>): string {
  const distinct = [...new Set(modelIds)];
  return distinct.length > 1 ? `Models tried: ${distinct.join(', ')}.` : '';
}

/** Removes the sentence added by `formatTriedModelsText`. */
export function stripTriedModelsText(text: string): string {
  return text.replace(/\s*Models tried: [^\n]*\.(?=\n|$)/u, '');
}

/**
 * Removes models of disabled providers from every role's environment variables
 * in place. The next usable fallback takes the place of a removed one.
 */
export function scrubDisabledModelsFromRoleEnv(env: ModelFallbackEnv): void {
  for (const role of TASK_MODEL_ROLES) {
    const {
      modelEnvVar,
      fallbackModelEnvVar,
      fallbackReasoningEnvVar,
      fallbackChainEnvVar,
    } = TASK_MODEL_ROLE_DESCRIPTORS[role];

    if (isTaskModelIdDisabled(env[modelEnvVar] ?? '')) delete env[modelEnvVar];

    const hasDisabledFallback =
      isTaskModelIdDisabled(env[fallbackModelEnvVar] ?? '') ||
      parseModelFallbackChain(env[fallbackChainEnvVar]).some((entry) =>
        isTaskModelIdDisabled(resolveFallbackModelId(entry) ?? ''),
      );
    if (!hasDisabledFallback) continue;

    const remaining = readModelFallbackChain(env, role).filter(
      (entry) => !isTaskModelIdDisabled(entry.modelId),
    );
    delete env[fallbackModelEnvVar];
    delete env[fallbackReasoningEnvVar];
    delete env[fallbackChainEnvVar];

    const [first] = remaining;
    if (!first) continue;
    env[fallbackModelEnvVar] = first.modelId;
    if (first.reasoningEffort) {
      env[fallbackReasoningEnvVar] = first.reasoningEffort;
    }
    if (remaining.length > 1) {
      env[fallbackChainEnvVar] = serializeModelFallbackChain(remaining);
    }
  }
}

function collectErrorValues(error: unknown): unknown[] {
  const queue: Array<{ value: unknown; depth: number }> = [
    { value: error, depth: 0 },
  ];
  const values: unknown[] = [];
  const seen = new Set<object>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > 6) continue;
    values.push(current.value);
    if (typeof current.value === 'string') {
      try {
        queue.push({
          value: JSON.parse(current.value),
          depth: current.depth + 1,
        });
      } catch {
        // Provider prose remains available to the classifiers below.
      }
      continue;
    }
    if (
      !current.value ||
      typeof current.value !== 'object' ||
      seen.has(current.value)
    )
      continue;
    seen.add(current.value);
    for (const nested of Object.values(current.value)) {
      queue.push({ value: nested, depth: current.depth + 1 });
    }
  }
  return values;
}

export function collectProviderErrorValues(error: unknown): unknown[] {
  return collectErrorValues(error);
}

export function extractProviderErrorHttpStatus(
  values: unknown[],
): number | undefined {
  for (const value of values) {
    const record = asRecord(value);
    if (!record) continue;
    for (const key of ['statusCode', 'status', 'code'] as const) {
      const candidate =
        asFiniteNumber(record[key]) ??
        (typeof record[key] === 'string' && /^\d{3}$/u.test(record[key].trim())
          ? Number(record[key].trim())
          : undefined);
      if (
        candidate &&
        Number.isInteger(candidate) &&
        candidate >= 400 &&
        candidate <= 599
      )
        return candidate;
    }
  }
  return undefined;
}

const REQUEST_BOUND_ERROR_NAMES = new Set([
  'contentfiltererror',
  'contextoverflowerror',
  'messageoutputlengtherror',
  'structuredoutputerror',
  'messageabortederror',
]);

// OpenCode 1.18.30 wraps model lookup failures as UnknownError and puts the
// original typed error only in data.message. Match that wire shape narrowly;
// stack text and mid-message mentions are not classification signals.
const WRAPPED_MODEL_NOT_FOUND_MESSAGE =
  /^(?:ProviderModelNotFoundError: )?Model not found: \S/u;

/** True for a failed model lookup that OpenCode reports as an UnknownError. */
export function isWrappedModelNotFoundError(error: unknown): boolean {
  const record = asRecord(error);
  return (
    asString(record?.name)?.trim().toLowerCase() === 'unknownerror' &&
    WRAPPED_MODEL_NOT_FOUND_MESSAGE.test(
      asString(asRecord(record?.data)?.message) ?? '',
    )
  );
}

/**
 * True when the request itself, its context, or a stop ended the prompt. The
 * model is not at fault then, and another one is no remedy.
 */
export function isRequestBoundInferenceError(error: unknown): boolean {
  return (
    isAgentSafetyStop(error) ||
    collectProviderErrorValues(error).some((value) =>
      typeof value === 'string'
        ? value.toLowerCase().includes('content_filter')
        : REQUEST_BOUND_ERROR_NAMES.has(
            asString(asRecord(value)?.name)?.trim().toLowerCase() ?? '',
          ),
    )
  );
}

export function classifyModelFallbackTrigger(
  error: unknown,
  { retriesUsed }: { retriesUsed: number },
): ModelFallbackTrigger | null {
  if (isAgentSafetyStop(error)) return null;
  if (isInferenceCreditsExhaustedError(error)) return 'immediate';
  const values = collectProviderErrorValues(error);
  const records = values.flatMap((value) => {
    const record = asRecord(value);
    return record ? [record] : [];
  });
  const names = new Set(
    records
      .map((record) => asString(record.name)?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
  );
  const text = values
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  const status = extractProviderErrorHttpStatus(values);
  const gatewayBlocked =
    status === 403 &&
    (values.some(
      (value) =>
        typeof value === 'string' && /^\s*(?:<!doctype|<html)/iu.test(value),
    ) ||
      text.includes('request was blocked by a gateway or proxy'));

  if (isRequestBoundInferenceError(error)) return null;
  if (
    status === 404 ||
    names.has('providermodelnotfounderror') ||
    records.some(isWrappedModelNotFoundError)
  ) {
    return 'immediate';
  }
  if (
    !gatewayBlocked &&
    (status === 401 || status === 403 || names.has('providerautherror'))
  ) {
    return 'immediate';
  }
  const retryable =
    gatewayBlocked ||
    status === undefined ||
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    records.some((record) => record.isRetryable === true);
  return retryable && retriesUsed >= MODEL_FALLBACK_PROVIDER_ERROR_RETRIES
    ? 'after_retries'
    : null;
}
import { isAgentSafetyStop } from './agent-safety';
