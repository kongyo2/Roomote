import { z } from 'zod';

import { MCP_INTEGRATIONS } from './mcp-oauth';
import { PRODUCT_NAME } from './constants';
import { collectReservedEnvReferences } from './reserved-mcp-env-vars';

export const CUSTOM_MCP_SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const ROOMOTE_MCP_ID = 'roomote';

export const HTTP_INTEGRATIONS_MCP_ID = '_roomote_http_integrations';

export const RESERVED_CUSTOM_MCP_SERVER_NAMES: ReadonlySet<string> = new Set([
  ROOMOTE_MCP_ID,
  HTTP_INTEGRATIONS_MCP_ID,
  'github',
  'slack',
  'gbrain',
  ...MCP_INTEGRATIONS.map((integration) => integration.id.toLowerCase()),
]);

export const CUSTOM_MCP_CONNECTION_PREFIX = 'custom:';

export const CUSTOM_MCP_PROXY_PATH_PREFIX = '/api/mcp/custom/';

export function customMcpConnectionId(serverId: string): string {
  return `${CUSTOM_MCP_CONNECTION_PREFIX}${serverId}`;
}

export function isCustomMcpConnectionId(mcpId: string): boolean {
  return mcpId.startsWith(CUSTOM_MCP_CONNECTION_PREFIX);
}

export function customMcpServerIdFromConnectionId(
  mcpId: string,
): string | null {
  return isCustomMcpConnectionId(mcpId)
    ? mcpId.slice(CUSTOM_MCP_CONNECTION_PREFIX.length)
    : null;
}

export const MAX_CUSTOM_MCP_SERVERS = 25;
export const MAX_PERSONAL_MCP_SERVERS = 10;

export const customMcpServerVisibilitySchema = z.enum(['owner', 'deployment']);
export type CustomMcpServerVisibility = z.infer<
  typeof customMcpServerVisibilitySchema
>;
export const DEFAULT_CUSTOM_MCP_SERVER_VISIBILITY = 'deployment' as const;
export const MAX_CUSTOM_MCP_HEADERS = 16;
export const MAX_CUSTOM_MCP_HEADER_VALUE_LENGTH = 4096;
export const MAX_CUSTOM_MCP_URL_LENGTH = 2048;

const DENIED_CUSTOM_MCP_HEADER_NAMES: ReadonlySet<string> = new Set([
  'host',
  'content-type',
  'content-length',
  'accept',
  'accept-encoding',
  'connection',
  'cookie',
  'transfer-encoding',
  'mcp-session-id',
  'mcp-protocol-version',
  'x-mcp-client',
]);

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// eslint-disable-next-line no-control-regex
const HEADER_VALUE_ILLEGAL_PATTERN = /[\u0000-\u0008\u000a-\u001f\u007f]/;

export function validateCustomMcpHeaderName(name: string): string | null {
  if (!HEADER_NAME_PATTERN.test(name)) {
    return `Header name '${name}' contains invalid characters.`;
  }

  if (DENIED_CUSTOM_MCP_HEADER_NAMES.has(name.toLowerCase())) {
    return (
      `Header '${name}' is managed by ${PRODUCT_NAME} and cannot be ` +
      `overridden on a custom MCP server.`
    );
  }

  return null;
}

export function validateCustomMcpServerUrl(value: string): string | null {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return 'Server URL must be an absolute HTTP(S) URL.';
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'Server URL must use http:// or https://.';
  }

  if (url.username || url.password) {
    return 'Server URL must not contain credentials.';
  }

  return null;
}

export const customMcpServerStdioConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

export type CustomMcpServerStdioConfig = z.infer<
  typeof customMcpServerStdioConfigSchema
>;

export const customMcpServerAuthTypeSchema = z.enum([
  'none',
  'static_headers',
  'oauth',
]);

export type CustomMcpServerAuthType = z.infer<
  typeof customMcpServerAuthTypeSchema
>;

export const customMcpServerNameSchema = z
  .string()
  .regex(
    CUSTOM_MCP_SERVER_NAME_PATTERN,
    'Server name must be a lowercase slug (letters, digits, "-", "_"), at most 64 characters.',
  )
  .superRefine((name, ctx) => {
    if (RESERVED_CUSTOM_MCP_SERVER_NAMES.has(name)) {
      ctx.addIssue({
        code: 'custom',
        message: `'${name}' is reserved by a built-in ${PRODUCT_NAME} integration.`,
      });
    }
  });

export const customMcpServerHeadersSchema = z
  .record(z.string(), z.string().max(MAX_CUSTOM_MCP_HEADER_VALUE_LENGTH))
  .superRefine((headers, ctx) => {
    const entries = Object.entries(headers);

    if (entries.length > MAX_CUSTOM_MCP_HEADERS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `At most ${MAX_CUSTOM_MCP_HEADERS} headers are allowed.`,
      });
      return;
    }

    for (const [name, value] of entries) {
      const nameError = validateCustomMcpHeaderName(name);

      if (nameError) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: nameError,
        });
      }

      if (HEADER_VALUE_ILLEGAL_PATTERN.test(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: `Header '${name}' contains control characters.`,
        });
      }
    }
  });

export function collectCustomMcpReservedReferences(
  strings: string[],
): string[] {
  return Array.from(new Set(strings.flatMap(collectReservedEnvReferences)));
}

function addReservedReferenceIssue(
  ctx: z.RefinementCtx,
  serverName: string,
  strings: string[],
): void {
  const reserved = collectCustomMcpReservedReferences(strings);

  if (reserved.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        `Custom MCP server '${serverName}' references reserved ` +
        `${PRODUCT_NAME} runtime environment variables ` +
        `(${reserved.join(', ')}). Define your own deployment environment ` +
        `variable under a different name and reference that instead.`,
    });
  }
}

export const MAX_CUSTOM_MCP_STDIO_ARGS = 32;
export const MAX_CUSTOM_MCP_STDIO_ENV_VARS = 16;

export const customMcpRemoteServerInputSchema = z
  .object({
    transport: z.literal('remote'),
    name: customMcpServerNameSchema,
    url: z.string().min(1).max(MAX_CUSTOM_MCP_URL_LENGTH),
    authType: customMcpServerAuthTypeSchema,
    headers: customMcpServerHeadersSchema.optional(),
    manualClientId: z.string().max(512).optional(),
    manualClientSecret: z.string().max(4096).optional(),
    oauthResourceIndicatorDisabled: z.boolean().optional(),
  })
  .superRefine((server, ctx) => {
    const urlError = validateCustomMcpServerUrl(server.url);

    if (urlError) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['url'],
        message: urlError,
      });
    }

    if (server.authType !== 'static_headers' && server.headers) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers'],
        message: 'Headers are only allowed with header authentication.',
      });
    }

    if (
      server.authType !== 'oauth' &&
      (server.manualClientId || server.manualClientSecret)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['manualClientId'],
        message: 'Client credentials are only allowed with OAuth.',
      });
    }

    addReservedReferenceIssue(ctx, server.name, [
      server.name,
      server.url,
      ...Object.entries(server.headers ?? {}).flat(),
    ]);
  });

export const customMcpStdioServerInputSchema = z
  .object({
    transport: z.literal('stdio'),
    name: customMcpServerNameSchema,
    stdio: customMcpServerStdioConfigSchema,
  })
  .superRefine((server, ctx) => {
    if ((server.stdio.args?.length ?? 0) > MAX_CUSTOM_MCP_STDIO_ARGS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stdio', 'args'],
        message: `At most ${MAX_CUSTOM_MCP_STDIO_ARGS} arguments are allowed.`,
      });
    }

    const envEntries = Object.entries(server.stdio.env ?? {});

    if (envEntries.length > MAX_CUSTOM_MCP_STDIO_ENV_VARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stdio', 'env'],
        message: `At most ${MAX_CUSTOM_MCP_STDIO_ENV_VARS} environment variables are allowed.`,
      });
    }

    addReservedReferenceIssue(ctx, server.name, [
      server.name,
      server.stdio.command,
      ...(server.stdio.args ?? []),
      ...envEntries.flat(),
    ]);
  });

export const customMcpServerInputSchema = z.union([
  customMcpRemoteServerInputSchema,
  customMcpStdioServerInputSchema,
]);

export type CustomMcpRemoteServerInput = z.infer<
  typeof customMcpRemoteServerInputSchema
>;
export type CustomMcpStdioServerInput = z.infer<
  typeof customMcpStdioServerInputSchema
>;
export type CustomMcpServerInput = z.infer<typeof customMcpServerInputSchema>;
