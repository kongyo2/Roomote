import { readFileSync } from 'node:fs';

import {
  and,
  db,
  eq,
  isBrainEnabled,
  isNull,
  mcpConnections,
  resetBrainIngestionState,
} from '@roomote/db/server';
import { decrypt, encrypt } from '@roomote/db/encryption';
import { Env } from '@roomote/env';
import {
  BRAIN_MCP_ID,
  isMcpConnectionGbrainConfig,
  type McpConnectionGbrainConfig,
} from '@roomote/types';

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/$/, '');
}

async function adminLogin(
  baseUrl: string,
  adminToken: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: adminToken }),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    throw new Error(
      `Brain admin login failed (${response.status}). Check the URL and admin bootstrap token.`,
    );
  }

  const setCookie = response.headers.get('set-cookie');
  const match = setCookie?.match(/gbrain_admin=([^;]+)/);

  if (!match) {
    throw new Error('Brain admin login did not return a session cookie.');
  }

  return `gbrain_admin=${match[1]}`;
}

async function registerClient(
  baseUrl: string,
  cookie: string,
  name: string,
  scopes: string,
): Promise<{ clientId: string; clientSecret: string }> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/admin/api/register-client`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name,
        scopes,
        grantTypes: ['client_credentials'],
      }),
    },
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Brain client registration failed for '${name}' (${response.status} ${body.slice(0, 200)})`,
    );
  }

  const payload = (await response.json()) as {
    clientId?: string;
    clientSecret?: string;
  };

  if (!payload.clientId || !payload.clientSecret) {
    throw new Error(
      `Brain client registration for '${name}' returned no credentials.`,
    );
  }

  return { clientId: payload.clientId, clientSecret: payload.clientSecret };
}

export type ProvisionedGbrainClients = {
  agent: { clientId: string; clientSecret: string };
  ingest: { clientId: string; clientSecret: string };
  maintenance: { clientId: string; clientSecret: string };
};

export async function provisionGbrainClients(
  baseUrl: string,
  adminToken: string,
): Promise<ProvisionedGbrainClients> {
  const cookie = await adminLogin(baseUrl, adminToken);

  const agent = await registerClient(baseUrl, cookie, 'roomote-agent', 'read');
  const ingest = await registerClient(
    baseUrl,
    cookie,
    'roomote-ingest',
    'read write',
  );
  const maintenance = await registerClient(
    baseUrl,
    cookie,
    'roomote-maintenance',
    'admin',
  );

  return { agent, ingest, maintenance };
}

export async function revokeGbrainClient(
  baseUrl: string,
  adminToken: string,
  clientId: string,
): Promise<void> {
  try {
    const cookie = await adminLogin(baseUrl, adminToken);

    await fetch(`${normalizeBaseUrl(baseUrl)}/admin/api/revoke-client`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ clientId }),
    });
  } catch (error) {
    console.warn(
      `[brain] best-effort client revocation failed for ${clientId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

type CachedToken = { accessToken: string; expiresAtMs: number };

const tokenCache = new Map<string, CachedToken>();

export async function mintGbrainAccessToken(
  baseUrl: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const cacheKey = `${normalizeBaseUrl(baseUrl)}::${clientId}`;
  const cached = tokenCache.get(cacheKey);

  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.accessToken;
  }

  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  if (!response.ok) {
    tokenCache.delete(cacheKey);
    const body = await response.text().catch(() => '');
    throw new Error(
      `Brain token mint failed (${response.status} ${body.slice(0, 200)})`,
    );
  }

  const payload = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
  };

  if (!payload.access_token) {
    throw new Error('Brain token mint returned no access token.');
  }

  const ttlMs = (payload.expires_in ?? 3600) * 1000;
  tokenCache.set(cacheKey, {
    accessToken: payload.access_token,
    expiresAtMs: Date.now() + Math.max(ttlMs - TOKEN_REFRESH_MARGIN_MS, 60_000),
  });

  return payload.access_token;
}

export async function resolveBrainConnection(
  role: 'agent' | 'ingest' | 'maintenance',
): Promise<{ baseUrl: string; token: string } | null> {
  if (!(await isBrainEnabled())) {
    return null;
  }

  const baseUrl = Env.R_GBRAIN_URL;

  if (!baseUrl) {
    return null;
  }

  const staticToken = {
    agent: Env.R_GBRAIN_AGENT_TOKEN,
    ingest: Env.R_GBRAIN_INGEST_TOKEN,
    maintenance: Env.R_GBRAIN_MAINTENANCE_TOKEN,
  }[role];

  if (staticToken) {
    return { baseUrl, token: staticToken };
  }

  const stored = await db.query.mcpConnections.findFirst({
    where: and(
      eq(mcpConnections.mcpId, BRAIN_MCP_ID),
      isNull(mcpConnections.userId),
    ),
  });

  let config = isMcpConnectionGbrainConfig(stored?.authConfig)
    ? stored.authConfig
    : null;

  if (!config) {
    config = await provisionAndStoreBrainClients(baseUrl);
  }

  if (!config) {
    return null;
  }

  const mint = async (
    resolved: McpConnectionGbrainConfig,
  ): Promise<{ baseUrl: string; token: string }> => {
    const clientId = {
      agent: resolved.agentClientId,
      ingest: resolved.ingestClientId,
      maintenance: resolved.maintenanceClientId,
    }[role];
    const encryptedSecret = {
      agent: resolved.encryptedAgentClientSecret,
      ingest: resolved.encryptedIngestClientSecret,
      maintenance: resolved.encryptedMaintenanceClientSecret,
    }[role];

    return {
      baseUrl: resolved.url,
      token: await mintGbrainAccessToken(
        resolved.url,
        clientId,
        decrypt(encryptedSecret),
      ),
    };
  };

  try {
    return await mint(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const clientGone =
      message.includes('invalid_grant') || message.includes('Client not found');

    if (!clientGone) {
      console.warn(
        `[brain] token mint failed for the ${role} client: ${message}`,
      );
      return null;
    }

    console.warn(
      '[brain] stored clients are unknown to the Brain; re-provisioning',
    );

    const reprovisioned = await provisionAndStoreBrainClients(baseUrl);

    if (!reprovisioned) {
      return null;
    }

    try {
      return await mint(reprovisioned);
    } catch (retryError) {
      console.warn(
        `[brain] token mint failed after re-provisioning: ${
          retryError instanceof Error ? retryError.message : String(retryError)
        }`,
      );
      return null;
    }
  }
}

function readGbrainAdminToken(): string | null {
  if (Env.R_GBRAIN_ADMIN_TOKEN) {
    return Env.R_GBRAIN_ADMIN_TOKEN;
  }

  if (Env.R_GBRAIN_ADMIN_TOKEN_FILE) {
    try {
      const token = readFileSync(Env.R_GBRAIN_ADMIN_TOKEN_FILE, 'utf8').trim();
      return token.length > 0 ? token : null;
    } catch {
      return null;
    }
  }

  return null;
}

async function provisionAndStoreBrainClients(
  baseUrl: string,
): Promise<McpConnectionGbrainConfig | null> {
  const adminToken = readGbrainAdminToken();

  if (!adminToken) {
    console.warn(
      '[brain] no admin bootstrap token available yet; skipping provisioning this pass',
    );
    return null;
  }

  try {
    const clients = await provisionGbrainClients(baseUrl, adminToken);
    const authConfig: McpConnectionGbrainConfig = {
      type: 'gbrain',
      url: baseUrl,
      agentClientId: clients.agent.clientId,
      encryptedAgentClientSecret: encrypt(clients.agent.clientSecret),
      ingestClientId: clients.ingest.clientId,
      encryptedIngestClientSecret: encrypt(clients.ingest.clientSecret),
      maintenanceClientId: clients.maintenance.clientId,
      encryptedMaintenanceClientSecret: encrypt(
        clients.maintenance.clientSecret,
      ),
    };

    await db
      .insert(mcpConnections)
      .values({
        userId: null,
        mcpId: BRAIN_MCP_ID,
        connectionRole: 'default',
        authConfig,
        enabled: true,
        authStatus: 'authenticated',
      })
      .onConflictDoUpdate({
        target: [
          mcpConnections.userId,
          mcpConnections.mcpId,
          mcpConnections.connectionRole,
        ],
        set: {
          authConfig,
          enabled: true,
          authStatus: 'authenticated',
          updatedAt: new Date(),
        },
      });

    await resetBrainIngestionState(db);

    console.log('[brain] provisioned scoped clients for the Brain');

    return authConfig;
  } catch (error) {
    console.warn(
      `[brain] provisioning failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

export type BrainAdminStats = {
  version: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  embeddedCount: number | null;
};

const BRAIN_STATS_TIMEOUT_MS = 4_000;

const BRAIN_STATS_CACHE_TTL_MS = 30_000;
const BRAIN_STATS_FAILURE_CACHE_TTL_MS = 5_000;

let brainStatsCache: {
  value: BrainAdminStats | null;
  expiresAtMs: number;
} | null = null;

export function resetBrainStatsCache(): void {
  brainStatsCache = null;
}

function toCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export async function readBrainStats(): Promise<BrainAdminStats | null> {
  const cached = brainStatsCache;

  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const value = await fetchBrainStats();

  brainStatsCache = {
    value,
    expiresAtMs:
      Date.now() +
      (value ? BRAIN_STATS_CACHE_TTL_MS : BRAIN_STATS_FAILURE_CACHE_TTL_MS),
  };

  return value;
}

async function fetchBrainStats(): Promise<BrainAdminStats | null> {
  const baseUrl = Env.R_GBRAIN_URL;
  const adminToken = readGbrainAdminToken();

  if (!baseUrl || !adminToken) {
    return null;
  }

  try {
    const deadline = AbortSignal.timeout(BRAIN_STATS_TIMEOUT_MS);
    const cookie = await adminLogin(baseUrl, adminToken, deadline);
    const response = await fetch(
      `${normalizeBaseUrl(baseUrl)}/admin/api/full-stats`,
      {
        headers: { cookie },
        signal: deadline,
      },
    );

    if (!response.ok) {
      throw new Error(`full-stats answered ${response.status}`);
    }

    const stats = (await response.json()) as Record<string, unknown>;

    return {
      version: typeof stats.version === 'string' ? stats.version : null,
      pageCount: toCount(stats.page_count),
      chunkCount: toCount(stats.chunk_count),
      embeddedCount: toCount(stats.embedded_count),
    };
  } catch (error) {
    console.warn(
      `[brain] admin stats read failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return null;
  }
}
