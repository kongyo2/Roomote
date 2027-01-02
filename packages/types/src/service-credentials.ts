import { z } from 'zod';

import {
  CREDENTIAL_EGRESS_READ_METHODS,
  credentialEgressAllowedMethodsSchema,
  credentialEgressHeaderNameSchema,
  credentialEgressMethodSchema,
  type CredentialEgressMethod,
} from './credential-egress';

export const SERVICE_CREDENTIAL_MAX_LIFETIME_HOURS = 8760;
export const SERVICE_CREDENTIAL_APPROVAL_WINDOW_HOURS = 24;
export const serviceCredentialVisibilitySchema = z.enum([
  'owner',
  'deployment',
]);
export type ServiceCredentialVisibility = z.infer<
  typeof serviceCredentialVisibilitySchema
>;
export const DEFAULT_SERVICE_CREDENTIAL_VISIBILITY = 'deployment' as const;

const serviceCredentialPrepareFields = {
  label: z.string().trim().min(1).max(80),
  origin: z.string().min(1).max(2048),
  headerName: credentialEgressHeaderNameSchema,
  lifetimeHours: z
    .number()
    .int()
    .min(1)
    .max(SERVICE_CREDENTIAL_MAX_LIFETIME_HOURS)
    .optional(),
  allowedMethods: credentialEgressAllowedMethodsSchema.default([
    ...CREDENTIAL_EGRESS_READ_METHODS,
  ]),
  visibility: serviceCredentialVisibilitySchema.default(
    DEFAULT_SERVICE_CREDENTIAL_VISIBILITY,
  ),
};

export const serviceCredentialPrepareSchema = z
  .object({
    ...serviceCredentialPrepareFields,
    headerPrefix: z.enum(['', 'Bearer ', 'Basic ', 'Token ']),
  })
  .strict();

export const serviceCredentialPrepareToolSchema = z
  .object({
    ...serviceCredentialPrepareFields,
    headerPrefix: z
      .enum(['Bearer', 'Basic', 'Token', 'Bearer ', 'Basic ', 'Token '])
      .optional()
      .transform((prefix) => (prefix ? `${prefix.trimEnd()} ` : '')),
  })
  .strict();

export const serviceCredentialCreateSchema = z
  .object({
    pendingRef: z.guid(),
    secret: z.string().min(8).max(4096),
    allowedMethods: credentialEgressAllowedMethodsSchema.optional(),
    visibility: serviceCredentialVisibilitySchema.optional(),
  })
  .strict();

export const serviceCredentialRevokeSchema = z
  .object({
    secretRef: z.guid(),
  })
  .strict();

export const serviceCredentialVisibilityUpdateSchema = z
  .object({
    secretRef: z.guid(),
    visibility: serviceCredentialVisibilitySchema,
  })
  .strict();

export const integrationCreateSchema = z
  .object({
    ...serviceCredentialPrepareFields,
    headerPrefix: z.enum(['', 'Bearer ', 'Basic ', 'Token ']),
    secret: z.string().min(8).max(4096),
  })
  .strict();

export const SERVICE_CREDENTIAL_REQUEST_BODY_MAX_BYTES = 65_536;

export const serviceCredentialRequestSchema = z
  .object({
    secretRef: z.guid(),
    method: credentialEgressMethodSchema,
    path: z.string().min(1).max(2048),
    accept: z.enum(['application/json', 'text/plain']).optional(),
    body: z
      .string()
      .max(SERVICE_CREDENTIAL_REQUEST_BODY_MAX_BYTES)
      .nullish()
      .describe(
        'Request body for an approved write method. GET/HEAD have no body: omit, use null, or use an empty string.',
      ),
    contentType: z
      .enum([
        'application/json',
        'text/plain',
        'application/x-www-form-urlencoded',
      ])
      .optional()
      .describe('Content type of the body; ignored for GET/HEAD.'),
  })
  .strict()
  .refine(
    (value) =>
      !((value.method === 'GET' || value.method === 'HEAD') && value.body),
    { message: 'GET/HEAD requests cannot carry a body' },
  );

export type ServiceCredentialCreate = z.infer<
  typeof serviceCredentialCreateSchema
>;
export type ServiceCredentialPrepare = z.infer<
  typeof serviceCredentialPrepareSchema
>;
export type IntegrationCreate = z.infer<typeof integrationCreateSchema>;
export type ServiceCredentialRequest = z.infer<
  typeof serviceCredentialRequestSchema
>;

export interface ServiceCredentialMetadata {
  secretRef: string;
  label: string;
  origin: string;
  headerName: ServiceCredentialPrepare['headerName'];
  headerPrefix: ServiceCredentialPrepare['headerPrefix'];
  allowedMethods: CredentialEgressMethod[];
  visibility: ServiceCredentialVisibility;
  ownerName: string | null;
  canManage: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ServiceCredentialPendingMetadata extends Omit<
  ServiceCredentialMetadata,
  'secretRef' | 'revokedAt' | 'expiresAt' | 'ownerName' | 'canManage'
> {
  pendingRef: string;
  lifetimeHours: number | null;
  expiresAt: string;
}

export interface ServiceCredentialApprovals {
  pending: ServiceCredentialPendingMetadata[];
  secrets: ServiceCredentialMetadata[];
}

export type ServiceCredentialRequestResult =
  | { success: true; status: number; body: string }
  | { success: false; error: 'Secret request unavailable' };

export const INTEGRATION_SAVED_TAG = 'integration_saved' as const;

const INTEGRATION_SAVED_OPEN = `<${INTEGRATION_SAVED_TAG}>`;
const INTEGRATION_SAVED_CLOSE = `</${INTEGRATION_SAVED_TAG}>`;

function leadingIntegrationSavedBlockEnd(text: string): number {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(INTEGRATION_SAVED_OPEN)) return -1;
  const close = trimmed.indexOf(
    INTEGRATION_SAVED_CLOSE,
    INTEGRATION_SAVED_OPEN.length,
  );
  return close === -1
    ? -1
    : text.length - trimmed.length + close + INTEGRATION_SAVED_CLOSE.length;
}

export function hasLeadingIntegrationSavedBlock(text: string): boolean {
  return leadingIntegrationSavedBlockEnd(text) !== -1;
}

export function stripLeadingIntegrationSavedBlock(text: string): string {
  const end = leadingIntegrationSavedBlockEnd(text);
  return end === -1 ? text : text.slice(end).trim();
}
