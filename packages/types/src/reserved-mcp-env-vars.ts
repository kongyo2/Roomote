export function isRoomoteNamespacedEnvVarName(name: string): boolean {
  return (
    name === 'AUTH_TOKEN' ||
    name === 'BASH_ENV' ||
    name.startsWith('ROOMOTE_') ||
    name.startsWith('JOB_AUTH_') ||
    name.startsWith('PREVIEW_AUTH_')
  );
}

export function isReservedRuntimeMcpEnvVarName(name: string): boolean {
  return (
    isRoomoteNamespacedEnvVarName(name) ||
    name === 'DATABASE_URL' ||
    name === 'REDIS_URL'
  );
}

export const REFUSED_ENV_REFERENCE_PLACEHOLDER =
  'roomote-refused-reserved-env-reference';

const OPENCODE_ENV_REFERENCE_PATTERN = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function redactReservedOpenCodeEnvReferences(value: string): string {
  return value.replace(OPENCODE_ENV_REFERENCE_PATTERN, (match, name: string) =>
    isReservedRuntimeMcpEnvVarName(name)
      ? REFUSED_ENV_REFERENCE_PLACEHOLDER
      : match,
  );
}

export function collectReservedOpenCodeEnvReferences(value: string): string[] {
  return Array.from(
    value.matchAll(OPENCODE_ENV_REFERENCE_PATTERN),
    (match) => match[1]!,
  ).filter(isReservedRuntimeMcpEnvVarName);
}

const ENV_VAR_REFERENCE_PATTERN_SOURCE =
  '\\$\\{([A-Za-z_][A-Za-z0-9_]*)\\}|\\$([A-Za-z_][A-Za-z0-9_]*)';

export function createEnvVarReferencePattern(): RegExp {
  return new RegExp(ENV_VAR_REFERENCE_PATTERN_SOURCE, 'g');
}

export function collectReservedEnvReferences(value: string): string[] {
  const shellReferences = Array.from(
    value.matchAll(createEnvVarReferencePattern()),
    (match) => (match[1] ?? match[2])!,
  ).filter(isReservedRuntimeMcpEnvVarName);

  return Array.from(
    new Set([
      ...shellReferences,
      ...collectReservedOpenCodeEnvReferences(value),
    ]),
  );
}
