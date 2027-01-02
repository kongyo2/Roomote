import { z } from 'zod';

export const CREDENTIAL_EGRESS_CONTROL_PLANE_PATH =
  '/api/internal/credential-egress';

export const CREDENTIAL_EGRESS_SUBSTITUTE_PREFIX = 'rses_';

export const CREDENTIAL_EGRESS_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
] as const;
export const credentialEgressMethodSchema = z.enum(CREDENTIAL_EGRESS_METHODS);

export const CREDENTIAL_EGRESS_HEADER_NAME_MAX_LENGTH = 64;

const RESERVED_CREDENTIAL_HEADER_NAMES = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'content-encoding',
  'content-length',
  'content-type',
  'cookie',
  'cookie2',
  'date',
  'expect',
  'forwarded',
  'host',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'if-unmodified-since',
  'keep-alive',
  'location',
  'origin',
  'pragma',
  'range',
  'referer',
  'set-cookie',
  'set-cookie2',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
  'www-authenticate',
  'x-real-ip',
]);

export function isCredentialEgressCredentialHeaderName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.length <= CREDENTIAL_EGRESS_HEADER_NAME_MAX_LENGTH &&
    /^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(lower) &&
    !RESERVED_CREDENTIAL_HEADER_NAMES.has(lower) &&
    !lower.startsWith('proxy-') &&
    !lower.startsWith('x-forwarded-') &&
    !lower.startsWith('sec-')
  );
}

export const credentialEgressHeaderNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isCredentialEgressCredentialHeaderName, {
    message: 'unsupported credential header',
  });
export type CredentialEgressMethod = z.infer<
  typeof credentialEgressMethodSchema
>;

export const CREDENTIAL_EGRESS_READ_METHODS = ['GET', 'HEAD'] as const;

export const credentialEgressAllowedMethodsSchema = z
  .array(credentialEgressMethodSchema)
  .min(1)
  .max(CREDENTIAL_EGRESS_METHODS.length)
  .refine((methods) => new Set(methods).size === methods.length)
  .transform((methods) =>
    CREDENTIAL_EGRESS_METHODS.filter((method) => methods.includes(method)),
  );

export function isReadOnlyMethodPolicy(
  methods: readonly CredentialEgressMethod[],
): boolean {
  return methods.every((method) =>
    (CREDENTIAL_EGRESS_READ_METHODS as readonly string[]).includes(method),
  );
}

const connectorIdentitySchema = z
  .string()
  .min(16)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

const requestPathSchema = z
  .string()
  .max(8192)
  .regex(/^\/[^\s\u0000-\u001f\u007f]*$/);

export const credentialEgressWorkloadRegisterSchema = z
  .object({
    runId: z.number().int().positive(),
    provider: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    connectorIdentity: connectorIdentitySchema,
    leaseSeconds: z.number().int().min(60).max(86_400).default(3_600),
  })
  .strict();

export const credentialEgressWorkloadLeaseSchema = z
  .object({
    leaseSeconds: z.number().int().min(60).max(86_400).default(3_600),
  })
  .strict();

export const CREDENTIAL_EGRESS_TERMINATION_REASONS = [
  'stopped',
  'completed',
  'failed',
  'provision_failed',
  'resumed',
  'actor_changed',
  'detached',
  'orphaned',
  'cleanup',
] as const;

export const credentialEgressWorkloadTerminateSchema = z
  .object({
    reason: z.enum(CREDENTIAL_EGRESS_TERMINATION_REASONS).default('cleanup'),
  })
  .strict();

export const CREDENTIAL_EGRESS_PHASES = [
  'request',
  'response',
  'stream',
] as const;
export type CredentialEgressPhase = (typeof CREDENTIAL_EGRESS_PHASES)[number];

const substituteSchema = z
  .string()
  .min(CREDENTIAL_EGRESS_SUBSTITUTE_PREFIX.length + 32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export const CREDENTIAL_EGRESS_PROXY_PATH = '/api/credential-egress';

export function credentialEgressProxyBaseUrl(
  apiBaseUrl: string,
  proxyHost?: string | null,
): string {
  if (proxyHost) return `https://${proxyHost}`;
  let end = apiBaseUrl.length;
  while (end > 0 && apiBaseUrl[end - 1] === '/') end--;
  return `${apiBaseUrl.slice(0, end)}${CREDENTIAL_EGRESS_PROXY_PATH}`;
}

export const credentialEgressProxyAuthorizeSchema = z
  .object({
    substitute: substituteSchema,
    method: credentialEgressMethodSchema,
    path: requestPathSchema,
    phase: z.enum(CREDENTIAL_EGRESS_PHASES).default('request'),
    authorizationId: z.guid().optional(),
  })
  .strict();

export type CredentialEgressWorkloadRegister = z.infer<
  typeof credentialEgressWorkloadRegisterSchema
>;
export type CredentialEgressWorkloadLease = z.infer<
  typeof credentialEgressWorkloadLeaseSchema
>;
export type CredentialEgressWorkloadTerminate = z.infer<
  typeof credentialEgressWorkloadTerminateSchema
>;
export type CredentialEgressProxyAuthorize = z.infer<
  typeof credentialEgressProxyAuthorizeSchema
>;

export interface CredentialEgressGrantPolicy {
  secretRef: string;
  label: string;
  origin: string;
  headerName: string;
  headerPrefix: '' | 'Bearer ' | 'Basic ' | 'Token ';
  allowedMethods: CredentialEgressMethod[];
  expiresAt: string | null;
}

export interface CredentialEgressSubstituteIssue extends CredentialEgressGrantPolicy {
  substitute: string;
}

export interface CredentialEgressWorkloadRegistration {
  workloadId: string;
  sessionId: string;
  generation: number;
  expiresAt: string;
  substitutes: CredentialEgressSubstituteIssue[];
}

export const CREDENTIAL_EGRESS_DENIAL_REASONS = [
  'malformed',
  'unknown_substitute',
  'workload_mismatch',
  'workload_inactive',
  'stale_generation',
  'grant_revoked',
  'grant_expired',
  'session_unavailable',
  'destination_mismatch',
  'method_not_allowed',
] as const;
export type CredentialEgressDenialReason =
  (typeof CREDENTIAL_EGRESS_DENIAL_REASONS)[number];

export type CredentialEgressAuthorization =
  | {
      allowed: true;
      authorizationId: string;
      workloadId: string;
      generation: number;
      sessionId: string;
      secretRef: string;
      expiresAt: string;
      credential?: {
        headerName: CredentialEgressGrantPolicy['headerName'];
        headerPrefix: CredentialEgressGrantPolicy['headerPrefix'];
        value: string;
      };
    }
  | { allowed: false; reason: CredentialEgressDenialReason };

export const CREDENTIAL_EGRESS_REVOCATION_KINDS = [
  'workload',
  'generation',
  'grant',
] as const;
export type CredentialEgressRevocationKind =
  (typeof CREDENTIAL_EGRESS_REVOCATION_KINDS)[number];

export const CREDENTIAL_EGRESS_WORKLOAD_ENV = {
  BOOTSTRAP_REQUIRED: 'ROOMOTE_CREDENTIAL_EGRESS_BOOTSTRAP_REQUIRED',
  BOOTSTRAP_NONCE: 'ROOMOTE_CREDENTIAL_EGRESS_BOOTSTRAP_NONCE',
  SERVICES: 'ROOMOTE_CREDENTIAL_EGRESS_SERVICES',
  BASE_URL: 'ROOMOTE_SERVICE_BASE_URL',
} as const;

export const CREDENTIAL_EGRESS_SERVICE_TOKEN_ENV_PREFIX =
  'ROOMOTE_SERVICE_TOKEN_';

export interface CredentialEgressWorkloadServiceManifestEntry extends CredentialEgressGrantPolicy {
  envName: string;
  baseUrl?: string;
}

export function credentialEgressServiceTokenEnvName(label: string): string {
  const normalized = label
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase();
  let start = 0;
  let end = normalized.length;
  while (start < end && normalized[start] === '_') start += 1;
  while (end > start && normalized[end - 1] === '_') end -= 1;
  const slug = normalized.slice(start, end);
  const safe =
    slug === '' ? 'SERVICE' : /^[0-9]/.test(slug) ? `_${slug}` : slug;
  return `${CREDENTIAL_EGRESS_SERVICE_TOKEN_ENV_PREFIX}${safe.slice(0, 96)}`;
}

export function buildCredentialEgressServiceTokenEnv(
  substitutes: readonly CredentialEgressSubstituteIssue[],
  options: { baseUrl?: string } = {},
): {
  tokens: Record<string, string>;
  manifest: CredentialEgressWorkloadServiceManifestEntry[];
} {
  const tokens: Record<string, string> = {};
  const manifest: CredentialEgressWorkloadServiceManifestEntry[] = [];
  for (const issue of substitutes) {
    const base = credentialEgressServiceTokenEnvName(issue.label);
    let envName = base;
    for (let n = 2; envName in tokens; n += 1) envName = `${base}_${n}`;
    tokens[envName] = issue.substitute;
    const { substitute: _omitted, ...policy } = issue;
    manifest.push({
      ...policy,
      envName,
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    });
  }
  return { tokens, manifest };
}

export function isCredentialEgressWorkloadEnvKey(key: string): boolean {
  return (
    key.startsWith(CREDENTIAL_EGRESS_SERVICE_TOKEN_ENV_PREFIX) ||
    (Object.values(CREDENTIAL_EGRESS_WORKLOAD_ENV) as string[]).includes(key)
  );
}
