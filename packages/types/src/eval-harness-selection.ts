import {
  type HarnessModelOverrides,
  type LaunchCodingHarness,
  type ReasoningEffort,
  isLaunchCodingHarness,
  launchCodingHarnesses,
} from './task-runs';

const OPENCODE_MODEL_PATTERN = /^[^/\s]+\/.+$/u;

export type EvalHarnessSelection =
  | {
      ok: true;
      harness?: LaunchCodingHarness;
      harnessModelOverrides?: HarnessModelOverrides;
    }
  | { ok: false; error: string };

export function resolveEvalHarnessSelection(input: {
  harness?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}): EvalHarnessSelection {
  const requestedHarness = input.harness?.trim();
  const trimmedModel = input.model?.trim() || undefined;

  let explicitHarness: LaunchCodingHarness | undefined;
  if (requestedHarness) {
    if (!isLaunchCodingHarness(requestedHarness)) {
      return {
        ok: false,
        error: `Unknown harness "${requestedHarness}". Use one of: ${launchCodingHarnesses.join(', ')}.`,
      };
    }
    explicitHarness = requestedHarness;
  }

  const effectiveHarness: LaunchCodingHarness | undefined =
    explicitHarness ?? (trimmedModel ? 'opencode-server' : undefined);

  if (trimmedModel) {
    if (!OPENCODE_MODEL_PATTERN.test(trimmedModel)) {
      return {
        ok: false,
        error: `Model "${trimmedModel}" must use OpenCode provider/model format.`,
      };
    }
  }

  const harnessModelOverrides: HarnessModelOverrides | undefined = !trimmedModel
    ? undefined
    : { 'opencode-server': trimmedModel };

  return {
    ok: true,
    ...(effectiveHarness ? { harness: effectiveHarness } : {}),
    ...(harnessModelOverrides ? { harnessModelOverrides } : {}),
  };
}
