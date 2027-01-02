import { FAST_AGENT_NATIVE_TOOL_NAMES } from '@roomote/types';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function declaredArgumentKeys(toolInputSchema: unknown): string[] | null {
  if (!isPlainRecord(toolInputSchema)) return null;
  if (toolInputSchema.type !== undefined && toolInputSchema.type !== 'object') {
    return null;
  }
  const properties = toolInputSchema.properties;
  if (!isPlainRecord(properties)) return null;
  if (toolInputSchema.additionalProperties !== false) return null;
  if (isPlainRecord(toolInputSchema.patternProperties)) return null;
  return Object.keys(properties);
}

export function describeUnknownIntegrationArguments(
  call: { integrationId: string; toolName: string },
  args: Record<string, unknown>,
  toolInputSchema: unknown,
): string | null {
  const declared = declaredArgumentKeys(toolInputSchema);
  if (!declared) return null;
  const declaredSet = new Set(declared);
  const unknown = Object.keys(args).filter((key) => !declaredSet.has(key));
  if (unknown.length === 0) return null;

  const accepted =
    declared.length > 0
      ? `This tool accepts: ${declared.join(', ')}.`
      : 'This tool takes no arguments.';
  const keyList = unknown.map((key) => `"${key}"`).join(', ');
  const wrapperHint = unknown.includes('args')
    ? ` Do not wrap arguments in an "args" field; that convention is only for ${FAST_AGENT_NATIVE_TOOL_NAMES.callIntegrationTool}. Pass each argument at the top level.`
    : '';
  return `Unknown argument ${unknown.length === 1 ? 'key' : 'keys'} ${keyList} for ${call.integrationId} tool ${call.toolName}. ${accepted}${wrapperHint}`;
}
