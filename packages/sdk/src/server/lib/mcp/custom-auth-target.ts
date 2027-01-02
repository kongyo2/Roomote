import { decrypt } from '@roomote/db/encryption';
import {
  customMcpServerIdFromConnectionId,
  type OAuthClientInformation,
  type OAuthServerMetadata,
} from '@roomote/types';

import { createBoundedCustomMcpFetch } from './custom-fetch';
import {
  findCustomMcpServerById,
  storeCustomMcpServerMetadata,
} from './custom-servers';
import {
  discoverOAuthEndpoints,
  OAuthTokenRequestError,
  type OAuthRequestOptions,
} from './oauth';

export interface CustomMcpAuthTarget {
  serverId: string;
  ownerUserId: string | null;
  createdByUserId: string | null;
  name: string;
  url: string;
  serverMetadata: OAuthServerMetadata | null;
  manualClient: OAuthClientInformation | null;
  oauthOptions: OAuthRequestOptions;
}

export async function resolveCustomMcpAuthTarget(
  mcpId: string,
): Promise<CustomMcpAuthTarget | null> {
  const serverId = customMcpServerIdFromConnectionId(mcpId);

  if (!serverId) {
    return null;
  }

  const server = await findCustomMcpServerById(serverId);

  if (!server?.url || server.authType !== 'oauth') {
    return null;
  }

  return {
    serverId,
    ownerUserId: server.ownerUserId,
    createdByUserId: server.createdByUserId,
    name: server.name,
    url: server.url,
    serverMetadata: server.oauthServerMetadata ?? null,
    manualClient: server.manualClientId
      ? {
          client_id: server.manualClientId,
          client_secret: server.manualClientSecret
            ? decrypt(server.manualClientSecret)
            : undefined,
          token_endpoint_auth_method: server.manualClientSecret
            ? 'client_secret_post'
            : 'none',
        }
      : null,
    oauthOptions: {
      fetchImpl: createBoundedCustomMcpFetch(),
      ...(server.oauthResourceIndicatorDisabled
        ? {}
        : { resource: server.url }),
    },
  };
}

export async function ensureCustomMcpServerMetadata(
  target: CustomMcpAuthTarget,
  signal?: AbortSignal,
): Promise<OAuthServerMetadata> {
  if (target.serverMetadata) {
    return target.serverMetadata;
  }

  const metadata = await discoverOAuthEndpoints(target.url, {
    ...target.oauthOptions,
    ...(signal ? { signal } : {}),
  });

  await storeCustomMcpServerMetadata(
    { id: target.serverId, ownerUserId: target.ownerUserId },
    metadata,
  );

  return metadata;
}

const DEFINITIVE_OAUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid_grant',
  'invalid_client',
]);

export function isDefinitiveOAuthRejection(error: unknown): boolean {
  return (
    error instanceof OAuthTokenRequestError &&
    error.oauthErrorCode !== null &&
    DEFINITIVE_OAUTH_ERROR_CODES.has(error.oauthErrorCode)
  );
}
