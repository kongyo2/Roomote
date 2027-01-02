import { createEnvVarReferencePattern } from '@roomote/types';

const ENV_VAR_REFERENCE_PATTERN = createEnvVarReferencePattern();

export function substituteEnvVars(
  vars: Record<string, string>,
  lookup: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(vars)) {
    result[key] = value.replace(
      ENV_VAR_REFERENCE_PATTERN,
      (match, braced: string | undefined, bare: string | undefined) => {
        const varName = braced ?? bare!;
        return varName in lookup ? lookup[varName]! : match;
      },
    );
  }

  return result;
}

export function collectEnvVarReferences(value: string): string[] {
  return Array.from(
    value.matchAll(ENV_VAR_REFERENCE_PATTERN),
    (match) => (match[1] ?? match[2])!,
  );
}

export function redactEnvVarReferences(
  values: Record<string, string>,
  shouldRedact: (name: string) => boolean,
  placeholder: string,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(values)) {
    result[key] = value.replace(
      ENV_VAR_REFERENCE_PATTERN,
      (match, braced: string | undefined, bare: string | undefined) =>
        shouldRedact(braced ?? bare!) ? placeholder : match,
    );
  }

  return result;
}
