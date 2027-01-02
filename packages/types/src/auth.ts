import { z } from 'zod';

export const runTokenPayloadSchema = z.object({
  iss: z.string().min(1, 'Issuer (iss) is required'),
  sub: z.string().min(1, 'Subject (sub) is required'),
  exp: z.number().int().positive('Expiration (exp) must be a positive integer'),
  iat: z.number().int().positive('Issued at (iat) must be a positive integer'),
  nbf: z.number().int().positive('Not before (nbf) must be a positive integer'),
  v: z.literal(1, { error: () => ({ message: 'Version must be 1' }) }),
  r: z.object({
    u: z.string().min(1, 'User ID must be non-empty when present').optional(),
    t: z.literal('run', {
      error: () => ({ message: 'Token type must be "run"' }),
    }),
  }),
});

export type RunTokenPayload = z.infer<typeof runTokenPayloadSchema>;

export type RunTokenPrincipal = 'user' | 'deployment';

export interface RunTokenContext {
  runId: number;
  userId: string | null;
  principal: RunTokenPrincipal;
  tokenType: 'run';
  version: number;
}

export const authTokenPayloadSchema = z.object({
  iss: z.string().min(1, 'Issuer (iss) is required'),
  sub: z.string().min(1, 'Subject (sub) is required'),
  exp: z.number().int().positive('Expiration (exp) must be a positive integer'),
  iat: z.number().int().positive('Issued at (iat) must be a positive integer'),
  nbf: z.number().int().positive('Not before (nbf) must be a positive integer'),
  v: z.literal(1, { error: () => ({ message: 'Version must be 1' }) }),
  r: z.object({
    u: z.string().min(1, 'User ID is required'),
    t: z.literal('auth', {
      error: () => ({ message: 'Token type must be "auth"' }),
    }),
  }),
});

export type AuthTokenPayload = z.infer<typeof authTokenPayloadSchema>;

export interface UserAuthTokenContext {
  userId: string;
  tokenType: 'auth';
  version: number;
}

export type AuthTokenContext = UserAuthTokenContext;

export const isUserToken = (
  token: { tokenType: string } | undefined,
): token is UserAuthTokenContext => token?.tokenType === 'auth';

export const mcpAccessTokenPayloadSchema = z.object({
  iss: z.string().min(1, 'Issuer (iss) is required'),
  sub: z.string().min(1, 'Subject (sub) is required'),
  aud: z.string().url('Audience (aud) must be a URL'),
  exp: z.number().int().positive('Expiration (exp) must be a positive integer'),
  iat: z.number().int().positive('Issued at (iat) must be a positive integer'),
  nbf: z.number().int().positive('Not before (nbf) must be a positive integer'),
  v: z.literal(1, { error: () => ({ message: 'Version must be 1' }) }),
  r: z.object({
    u: z.string().min(1, 'User ID is required'),
    t: z.literal('mcp', {
      error: () => ({ message: 'Token type must be "mcp"' }),
    }),
    s: z.array(z.string().min(1)).min(1, 'At least one scope is required'),
    c: z.string().min(1),
    g: z.string().min(1),
  }),
});

export type McpAccessTokenPayload = z.infer<typeof mcpAccessTokenPayloadSchema>;

export interface McpAccessTokenContext {
  userId: string;
  clientId?: string;
  grantId?: string;
  tokenType: 'mcp';
  version: number;
  resource: string;
  scopes: string[];
}

export const previewTokenPayloadSchema = z.object({
  iss: z.string().min(1, 'Issuer (iss) is required'),
  sub: z.literal('preview', {
    error: () => ({ message: 'Subject must be "preview"' }),
  }),
  exp: z.number().int().positive('Expiration (exp) must be a positive integer'),
  iat: z.number().int().positive('Issued at (iat) must be a positive integer'),
  nbf: z.number().int().positive('Not before (nbf) must be a positive integer'),
  v: z.literal(1, { error: () => ({ message: 'Version must be 1' }) }),
  r: z.object({
    u: z.string().min(1, 'User ID is required'),
    t: z.literal('pt', {
      error: () => ({ message: 'Token type must be "pt"' }),
    }),
  }),
});

export type PreviewTokenPayload = z.infer<typeof previewTokenPayloadSchema>;

export interface PreviewTokenContext {
  userId: string;
  tokenType: 'pt';
  version: number;
}

export const sandboxOidcTokenPayloadSchema = z.object({
  iss: z.string().min(1, 'Issuer (iss) is required'),
  sub: z.string().min(1, 'Subject (sub) is required'),
  aud: z.string().min(1, 'Audience (aud) is required'),
  exp: z.number().int().positive('Expiration (exp) must be a positive integer'),
  iat: z.number().int().positive('Issued at (iat) must be a positive integer'),
  nbf: z.number().int().positive('Not before (nbf) must be a positive integer'),
  jti: z.string().min(1, 'JWT ID (jti) is required'),
  environment_id: z.string().min(1, 'Environment ID is required'),
});

export type SandboxOidcTokenPayload = z.infer<
  typeof sandboxOidcTokenPayloadSchema
>;
