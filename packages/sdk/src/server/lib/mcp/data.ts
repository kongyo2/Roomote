import {
  and,
  eq,
  db,
  mcpConnections,
  mcpOauthReplays,
  oauthState,
  sql,
} from '@roomote/db/server';
import { encrypt, decrypt, decryptText } from '@roomote/db/encryption';
import type {
  OAuthTokens,
  OAuthClientInformation,
  McpConnectionOAuthConfig,
  McpConnectionRole,
} from '@roomote/types';
import {
  getMcpIntegrationOauthEndpoints,
  getMcpIntegrationOauthResource,
  MCP_INTEGRATIONS,
} from '@roomote/types';

const MIN_ENCRYPTED_LENGTH = 88;

function isEncrypted(value: string): boolean {
  return (
    value.length >= MIN_ENCRYPTED_LENGTH && /^[A-Za-z0-9+/=]+$/.test(value)
  );
}

export async function storeOAuthStateWithId(
  state: string,
  connectionId: string,
  codeVerifier: string,
  replayToken?: string,
): Promise<void> {
  const expiresAt = Date.now() + 10 * 60 * 1000;

  await db.insert(oauthState).values({
    id: state,
    connectionId,
    codeVerifier,
    replayToken,
    expiresAt,
  });
}

export async function consumeOAuthState(state: string): Promise<{
  connectionId: string;
  codeVerifier: string;
  replayToken?: string | null;
} | null> {
  const [record] = await db
    .delete(oauthState)
    .where(eq(oauthState.id, state))
    .returning();

  if (!record) {
    return null;
  }

  if (record.expiresAt < Date.now()) {
    return null;
  }

  const rawVerifier = record.codeVerifier;
  if (!rawVerifier) {
    return null;
  }
  let codeVerifier: string = rawVerifier;
  if (isEncrypted(rawVerifier)) {
    try {
      codeVerifier = decryptText(rawVerifier);
    } catch {
      // Fallback: treat as plaintext
    }
  }

  return {
    connectionId: record.connectionId,
    codeVerifier,
    replayToken: record.replayToken,
  };
}

export async function createMcpOauthReplay(input: {
  token: string;
  userId?: string | null;
  mcpId: string;
  connectionRole: McpConnectionRole;
  connectionId?: string | null;
  sessionId?: string | null;
  payload?: unknown;
  metadata?: Record<string, unknown>;
  redirectTo?: string | null;
  expiresAt: Date;
}): Promise<void> {
  await db.insert(mcpOauthReplays).values({
    token: input.token,
    userId: input.userId ?? null,
    mcpId: input.mcpId,
    connectionRole: input.connectionRole,
    connectionId: input.connectionId ?? null,
    sessionId: input.sessionId ?? null,
    payload: input.payload ?? null,
    metadata: input.metadata ?? {},
    redirectTo: input.redirectTo ?? null,
    expiresAt: input.expiresAt,
  });
}

export async function consumeMcpOauthReplay(token: string) {
  const [record] = await db
    .delete(mcpOauthReplays)
    .where(eq(mcpOauthReplays.token, token))
    .returning();

  if (!record) {
    return null;
  }

  if (record.expiresAt < new Date()) {
    return null;
  }

  return record;
}

export async function getMcpOauthReplay(token: string) {
  const record = await db.query.mcpOauthReplays.findFirst({
    where: eq(mcpOauthReplays.token, token),
  });

  if (!record || record.expiresAt < new Date()) {
    return null;
  }

  return record;
}

export async function updateMcpOauthReplay(
  token: string,
  input: {
    connectionId?: string | null;
    userId?: string | null;
    redirectTo?: string | null;
  },
) {
  const [record] = await db
    .update(mcpOauthReplays)
    .set({
      ...(input.connectionId !== undefined
        ? { connectionId: input.connectionId }
        : {}),
      ...(input.userId !== undefined ? { userId: input.userId } : {}),
      ...(input.redirectTo !== undefined
        ? { redirectTo: input.redirectTo }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(mcpOauthReplays.token, token))
    .returning();

  return record ?? null;
}

export async function storeTokens(
  connectionId: string,
  tokens: OAuthTokens,
): Promise<void> {
  const tokenExpiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000)
    : null;

  await db
    .update(mcpConnections)
    .set({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || null,
      tokenExpiresAt,
      scopes: tokens.scope ? tokens.scope.split(/[\s,]+/).filter(Boolean) : [],
      authStatus: 'authenticated',
      enabled: true,
      updatedAt: new Date(),
    })
    .where(eq(mcpConnections.id, connectionId));
}

async function getStoredOAuthState(connectionId: string) {
  const connection = await db.query.mcpConnections.findFirst({
    where: eq(mcpConnections.id, connectionId),
  });

  if (!connection?.accessToken || connection.authStatus === 'error') {
    return undefined;
  }

  const result: OAuthTokens = {
    access_token: decryptText(connection.accessToken),
    token_type: 'Bearer',
  };

  if (connection.refreshToken) {
    result.refresh_token = decryptText(connection.refreshToken);
  }

  if (connection.tokenExpiresAt) {
    const remainingMs = connection.tokenExpiresAt.getTime() - Date.now();
    if (remainingMs > 0) {
      result.expires_in = Math.floor(remainingMs / 1000);
    }
  } else {
    result.expires_in = -1;
  }

  if (connection.scopes && connection.scopes.length > 0) {
    result.scope = connection.scopes.join(' ');
  }

  return { tokens: result, connection };
}

export async function hasValidOAuthTokens(
  connectionId: string,
): Promise<boolean> {
  const connection = await db.query.mcpConnections.findFirst({
    where: eq(mcpConnections.id, connectionId),
  });

  if (!connection?.accessToken) {
    return false;
  }

  if (!connection.tokenExpiresAt || connection.tokenExpiresAt > new Date()) {
    return true;
  }

  return !!connection.refreshToken;
}

export async function storeClientInformation(
  connectionId: string,
  clientInfo: OAuthClientInformation,
  redirectUri: string,
): Promise<void> {
  const existingConnection = await db.query.mcpConnections.findFirst({
    where: eq(mcpConnections.id, connectionId),
    columns: {
      authConfig: true,
    },
  });

  const authConfig: McpConnectionOAuthConfig = {
    ...(existingConnection?.authConfig &&
    typeof existingConnection.authConfig === 'object'
      ? existingConnection.authConfig
      : {}),
    type: 'oauth_client',
    registered_redirect_uri: redirectUri,
    client_id: clientInfo.client_id,
    client_secret: clientInfo.client_secret
      ? encrypt(clientInfo.client_secret)
      : undefined,
    client_id_issued_at: clientInfo.client_id_issued_at,
    client_secret_expires_at: clientInfo.client_secret_expires_at,
    token_endpoint_auth_method: clientInfo.token_endpoint_auth_method,
  };

  await db
    .update(mcpConnections)
    .set({
      authConfig,
      updatedAt: new Date(),
    })
    .where(eq(mcpConnections.id, connectionId));
}

export async function updateAuthStatus(
  connectionId: string,
  authStatus: 'pending' | 'authenticated' | 'error',
  enabled?: boolean,
): Promise<void> {
  const set: Record<string, unknown> = {
    authStatus,
    updatedAt: new Date(),
  };
  if (enabled !== undefined) {
    set.enabled = enabled;
  }
  await db
    .update(mcpConnections)
    .set(set)
    .where(eq(mcpConnections.id, connectionId));
}

export async function getClientInformation(
  connectionId: string,
  options?: {
    expectedRedirectUri?: string;
  },
): Promise<OAuthClientInformation | undefined> {
  const connection = await db.query.mcpConnections.findFirst({
    where: eq(mcpConnections.id, connectionId),
  });

  if (!connection?.authConfig) {
    return undefined;
  }

  const config = connection.authConfig;
  if ('type' in config && config.type === 'oauth_client' && config.client_id) {
    if (
      options?.expectedRedirectUri &&
      typeof config.registered_redirect_uri === 'string' &&
      config.registered_redirect_uri.length > 0 &&
      config.registered_redirect_uri !== options.expectedRedirectUri
    ) {
      return undefined;
    }

    const tokenEndpointAuthMethod =
      config.token_endpoint_auth_method ??
      (config.client_secret ? 'client_secret_post' : 'none');

    return {
      client_id: config.client_id,
      client_secret: config.client_secret
        ? decrypt(config.client_secret)
        : undefined,
      client_id_issued_at: config.client_id_issued_at,
      client_secret_expires_at: config.client_secret_expires_at,
      token_endpoint_auth_method: tokenEndpointAuthMethod,
    };
  }

  return undefined;
}

export async function getValidAccessToken(
  connectionId: string,
  mcpUrl: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const { discoverOAuthEndpoints, refreshOAuthToken, tokenNeedsRefresh } =
    await import('./oauth');

  const stored = await getStoredOAuthState(connectionId);
  if (!stored) {
    return undefined;
  }
  const { tokens: storedTokens, connection } = stored;

  let accessToken = storedTokens.access_token;

  const noExpiration = storedTokens.expires_in === -1;
  const tokenExpired = !noExpiration && !storedTokens.expires_in;
  const expiresAt =
    storedTokens.expires_in && storedTokens.expires_in > 0
      ? new Date(Date.now() + storedTokens.expires_in * 1000)
      : null;
  const needsRefresh =
    !noExpiration && (tokenExpired || tokenNeedsRefresh(expiresAt));

  if (needsRefresh) {
    if (storedTokens.refresh_token) {
      const {
        resolveCustomMcpAuthTarget,
        ensureCustomMcpServerMetadata,
        isDefinitiveOAuthRejection,
      } = await import('./custom-auth-target');

      const customTarget = await resolveCustomMcpAuthTarget(connection.mcpId);

      try {
        const clientInfo =
          customTarget?.manualClient ??
          (await getClientInformation(connectionId));

        if (clientInfo) {
          let tokenEndpoint: string;
          let oauthOptions: import('./oauth').OAuthRequestOptions | undefined;

          if (customTarget) {
            const metadata = await ensureCustomMcpServerMetadata(
              customTarget,
              signal,
            );
            tokenEndpoint = metadata.token_endpoint;
            oauthOptions = {
              ...customTarget.oauthOptions,
              ...(signal ? { signal } : {}),
            };
          } else {
            const integration = MCP_INTEGRATIONS.find(
              (candidate) => candidate.url === mcpUrl,
            );
            const resource = getMcpIntegrationOauthResource(integration);
            const tokenRequestFormat = integration?.oauthTokenRequestFormat;
            const usePkce = integration?.oauthPkce === false;
            oauthOptions =
              integration &&
              (signal || resource || tokenRequestFormat || usePkce)
                ? {
                    ...(signal ? { signal } : {}),
                    ...(resource ? { resource } : {}),
                    ...(tokenRequestFormat
                      ? {
                          tokenRequestFormat: tokenRequestFormat,
                        }
                      : {}),
                    ...(usePkce ? { usePkce: false } : {}),
                  }
                : undefined;
            tokenEndpoint =
              getMcpIntegrationOauthEndpoints(integration)?.tokenEndpoint ??
              (await discoverOAuthEndpoints(mcpUrl, oauthOptions))
                .token_endpoint;
          }

          const newTokens = await refreshOAuthToken(
            tokenEndpoint,
            clientInfo,
            storedTokens.refresh_token,
            oauthOptions,
          );
          if (!newTokens.refresh_token) {
            newTokens.refresh_token = storedTokens.refresh_token;
          }
          await storeTokens(connectionId, newTokens);
          accessToken = newTokens.access_token;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        console.error(`[getValidAccessToken] Token refresh failed:`, message);

        if (isDefinitiveOAuthRejection(error)) {
          const rejected = await db
            .update(mcpConnections)
            .set({ authStatus: 'error', updatedAt: new Date() })
            .where(
              and(
                eq(mcpConnections.id, connectionId),
                sql`${mcpConnections.accessToken} = ${connection.accessToken}`,
                sql`${mcpConnections.refreshToken} IS NOT DISTINCT FROM ${connection.refreshToken}`,
                sql`${mcpConnections.authStatus} IS NOT DISTINCT FROM ${connection.authStatus}`,
              ),
            )
            .returning({ id: mcpConnections.id });

          if (rejected.length === 0) {
            const current = await getStoredOAuthState(connectionId);
            if (
              current &&
              (current.tokens.expires_in === -1 ||
                (current.tokens.expires_in ?? 0) > 0)
            ) {
              return current.tokens.access_token;
            }
          }

          return undefined;
        }
      }
    } else {
      return undefined;
    }
  }

  return accessToken;
}
