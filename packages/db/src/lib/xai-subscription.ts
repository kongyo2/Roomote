import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';

import {
  DEFAULT_XAI_OAUTH_CLIENT_ID,
  XAI_DEFAULT_ACCESS_TOKEN_TTL_MS,
  XAI_OAUTH_CLIENT_ID_ENV_VAR_NAME,
  XAI_OAUTH_DEVICE_CODE_ENDPOINT,
  XAI_OAUTH_DEVICE_VERIFICATION_URL,
  XAI_OAUTH_SCOPE,
  XAI_OAUTH_TOKEN_ENDPOINT,
  XAI_POLL_SLOW_DOWN_MS,
  XAI_REFRESH_SAFETY_MARGIN_MS,
} from '@roomote/types';

import { type DatabaseOrTransaction, db } from '../db';
import { decryptSecrets, encryptJSON } from '../encryption';
import { deploymentSecrets } from '../schema';

const XAI_SUBSCRIPTION_SECRET_NAME = 'XAI_SUBSCRIPTION_OAUTH';
const XAI_SUBSCRIPTION_PENDING_SECRET_NAME = 'XAI_SUBSCRIPTION_PENDING_DEVICE';
const XAI_SUBSCRIPTION_ADVISORY_LOCK_KEY = 'roomote-xai-subscription-refresh';
const XAI_SUBSCRIPTION_DEVICE_LOCK_KEY = 'roomote-xai-subscription-device';

interface XaiPendingDeviceFlow {
  claimId: string;
  deviceCode?: string;
  expiresAt: number;
  startedAt: string;
}

const SUPERSEDED_DEVICE_FLOW_ERROR =
  'This xAI device authorization is no longer active. Restart the connection.';

export type XaiSubscriptionStatusValue = 'connected' | 'error' | 'disconnected';

export interface XaiSubscriptionRecord {
  refresh: string;
  access: string;
  expires: number;
  email?: string;
  status: XaiSubscriptionStatusValue;
  error?: string;
  connectedAt: string;
  updatedAt: string;
}

export interface XaiSubscriptionPublicStatus {
  connected: boolean;
  status: XaiSubscriptionStatusValue;
  email?: string;
  error?: string;
  connectedAt?: string;
  updatedAt?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
  interval?: number;
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri?: string;
  verification_uri_complete?: string;
  interval?: number;
  expires_in?: number;
}

interface IdTokenClaims {
  email?: string;
}

export function resolveXaiOAuthClientId(
  runtimeEnv: Partial<Record<string, string | undefined>> = process.env,
): string {
  return (
    runtimeEnv[XAI_OAUTH_CLIENT_ID_ENV_VAR_NAME]?.trim() ||
    DEFAULT_XAI_OAUTH_CLIENT_ID
  );
}

function parseJwtClaims(token: string): IdTokenClaims | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return undefined;
  }
  try {
    return JSON.parse(
      Buffer.from(parts[1]!, 'base64url').toString('utf-8'),
    ) as IdTokenClaims;
  } catch {
    return undefined;
  }
}

function extractEmailFromTokens(tokens: TokenResponse): string | undefined {
  if (tokens.id_token) {
    const claims = parseJwtClaims(tokens.id_token);
    if (claims?.email) {
      return claims.email;
    }
  }
  return undefined;
}

function resolveAccessTokenExpires(tokens: TokenResponse, now: number): number {
  const ttlMs =
    tokens.expires_in && tokens.expires_in > 0
      ? tokens.expires_in * 1000
      : XAI_DEFAULT_ACCESS_TOKEN_TTL_MS;
  return now + ttlMs;
}

async function loadSecretValue<T>(
  executor: DatabaseOrTransaction,
  secretName: string,
): Promise<T | null> {
  const [row] = await executor
    .select({ value: deploymentSecrets.value })
    .from(deploymentSecrets)
    .where(sql`${deploymentSecrets.name} = ${secretName}`)
    .limit(1);

  if (!row) {
    return null;
  }

  return decryptSecrets<T>(row.value);
}

async function persistSecretValue(
  executor: DatabaseOrTransaction,
  secretName: string,
  value: unknown,
): Promise<void> {
  const encrypted = encryptJSON(value);

  await executor
    .insert(deploymentSecrets)
    .values({
      name: secretName,
      value: encrypted,
    })
    .onConflictDoUpdate({
      target: deploymentSecrets.name,
      set: {
        value: encrypted,
        updatedAt: new Date(),
      },
    });
}

async function deleteSecretValue(
  executor: DatabaseOrTransaction,
  secretName: string,
): Promise<void> {
  await executor
    .delete(deploymentSecrets)
    .where(sql`${deploymentSecrets.name} = ${secretName}`);
}

async function loadRecord(
  executor: DatabaseOrTransaction = db,
): Promise<XaiSubscriptionRecord | null> {
  return loadSecretValue<XaiSubscriptionRecord>(
    executor,
    XAI_SUBSCRIPTION_SECRET_NAME,
  );
}

async function persistRecord(
  executor: DatabaseOrTransaction,
  record: XaiSubscriptionRecord,
): Promise<void> {
  await persistSecretValue(executor, XAI_SUBSCRIPTION_SECRET_NAME, record);
}

async function loadPendingDeviceFlow(
  executor: DatabaseOrTransaction = db,
): Promise<XaiPendingDeviceFlow | null> {
  return loadSecretValue<XaiPendingDeviceFlow>(
    executor,
    XAI_SUBSCRIPTION_PENDING_SECRET_NAME,
  );
}

async function persistPendingDeviceFlow(
  executor: DatabaseOrTransaction,
  pending: XaiPendingDeviceFlow,
): Promise<void> {
  await persistSecretValue(
    executor,
    XAI_SUBSCRIPTION_PENDING_SECRET_NAME,
    pending,
  );
}

async function clearPendingDeviceFlow(
  executor: DatabaseOrTransaction,
): Promise<void> {
  await deleteSecretValue(executor, XAI_SUBSCRIPTION_PENDING_SECRET_NAME);
}

function isActivePendingDeviceFlow(
  pending: XaiPendingDeviceFlow | null,
  deviceCode: string,
  now: number = Date.now(),
): boolean {
  return Boolean(
    pending &&
    pending.deviceCode &&
    pending.deviceCode === deviceCode &&
    pending.expiresAt > now,
  );
}

type XaiLockKind = 'device' | 'refresh' | 'both';

async function withXaiSubscriptionLock(
  executor: DatabaseOrTransaction,
  kind: XaiLockKind,
  body: (tx: DatabaseOrTransaction) => Promise<void>,
): Promise<void> {
  const maybeTx = executor as DatabaseOrTransaction & {
    transaction?: (
      fn: (tx: DatabaseOrTransaction) => Promise<void>,
    ) => Promise<void>;
    execute?: (query: unknown) => Promise<unknown>;
  };

  if (typeof maybeTx.transaction === 'function') {
    await maybeTx.transaction(async (tx) => {
      if (typeof tx.execute === 'function') {
        if (kind === 'refresh' || kind === 'both') {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${XAI_SUBSCRIPTION_ADVISORY_LOCK_KEY}))`,
          );
        }
        if (kind === 'device' || kind === 'both') {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${XAI_SUBSCRIPTION_DEVICE_LOCK_KEY}))`,
          );
        }
      }
      await body(tx);
    });
    return;
  }

  await body(executor);
}

async function withDeviceAuthLock(
  executor: DatabaseOrTransaction,
  body: (tx: DatabaseOrTransaction) => Promise<void>,
): Promise<void> {
  await withXaiSubscriptionLock(executor, 'device', body);
}

function isTerminalXaiRefreshFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/invalid_grant/i.test(message)) {
    return true;
  }
  if (/xAI token refresh failed: (401|403)\b/.test(message)) {
    return true;
  }
  if (/no access_token/i.test(message)) {
    return true;
  }
  return false;
}

export async function getXaiSubscription(
  executor: DatabaseOrTransaction = db,
): Promise<XaiSubscriptionRecord | null> {
  return loadRecord(executor);
}

export async function isXaiSubscriptionConnected(
  executor: DatabaseOrTransaction = db,
): Promise<boolean> {
  const record = await loadRecord(executor);
  return Boolean(record && record.status === 'connected');
}

export async function getXaiSubscriptionStatus(
  executor: DatabaseOrTransaction = db,
): Promise<XaiSubscriptionPublicStatus> {
  const record = await loadRecord(executor);

  if (!record) {
    return { connected: false, status: 'disconnected' };
  }

  return {
    connected: record.status === 'connected',
    status: record.status,
    ...(record.email && { email: record.email }),
    ...(record.error && { error: record.error }),
    ...(record.connectedAt && { connectedAt: record.connectedAt }),
    ...(record.updatedAt && { updatedAt: record.updatedAt }),
  };
}

export async function saveXaiSubscription(
  tokens: TokenResponse,
  executor: DatabaseOrTransaction = db,
  existing?: XaiSubscriptionRecord | null,
): Promise<XaiSubscriptionRecord> {
  const now = Date.now();
  const email = extractEmailFromTokens(tokens) ?? existing?.email;
  const refresh = tokens.refresh_token ?? existing?.refresh;

  if (!refresh) {
    throw new Error('xAI token response did not include a refresh_token.');
  }

  const record: XaiSubscriptionRecord = {
    refresh,
    access: tokens.access_token,
    expires: resolveAccessTokenExpires(tokens, now),
    ...(email && { email }),
    status: 'connected',
    connectedAt: existing?.connectedAt ?? new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };

  await persistRecord(executor, record);
  return record;
}

export async function disconnectXaiSubscription(
  executor: DatabaseOrTransaction = db,
): Promise<void> {
  await withXaiSubscriptionLock(executor, 'both', async (tx) => {
    await deleteSecretValue(tx, XAI_SUBSCRIPTION_SECRET_NAME);
    await clearPendingDeviceFlow(tx);
  });
}

export type FreshXaiAccessToken = {
  access: string;
  expires: number;
  email?: string;
};

function toPublicAccessToken(
  record: XaiSubscriptionRecord,
): FreshXaiAccessToken {
  return {
    access: record.access,
    expires: record.expires,
    ...(record.email && { email: record.email }),
  };
}

export async function getFreshXaiAccessToken(
  options: {
    executor?: DatabaseOrTransaction;
    fetchImpl?: typeof fetch;
    now?: number;
  } = {},
): Promise<FreshXaiAccessToken | null> {
  const executor = options.executor ?? db;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const existing = await loadRecord(executor);

  if (!existing || existing.status !== 'connected') {
    return null;
  }

  if (existing.expires > now + XAI_REFRESH_SAFETY_MARGIN_MS) {
    return toPublicAccessToken(existing);
  }

  type RefreshSnapshot = {
    refresh: string;
    access: string;
    expires: number;
    email?: string;
    connectedAt: string;
  };
  const lockPhase: {
    refreshSnapshot: RefreshSnapshot | null;
    alreadyFresh: XaiSubscriptionRecord | null;
  } = {
    refreshSnapshot: null,
    alreadyFresh: null,
  };

  await withXaiSubscriptionLock(executor, 'both', async (tx) => {
    const locked = await loadRecord(tx);

    if (!locked || locked.status !== 'connected') {
      return;
    }

    if (locked.expires > now + XAI_REFRESH_SAFETY_MARGIN_MS) {
      lockPhase.alreadyFresh = locked;
      return;
    }

    lockPhase.refreshSnapshot = {
      refresh: locked.refresh,
      access: locked.access,
      expires: locked.expires,
      ...(locked.email && { email: locked.email }),
      connectedAt: locked.connectedAt,
    };
  });

  if (lockPhase.alreadyFresh) {
    return toPublicAccessToken(lockPhase.alreadyFresh);
  }

  const snapshot = lockPhase.refreshSnapshot;
  if (!snapshot) {
    return null;
  }

  type RefreshHttpResult =
    | { ok: true; tokens: TokenResponse }
    | { ok: false; error: Error };

  let httpResult: RefreshHttpResult;
  try {
    const clientId = resolveXaiOAuthClientId();
    const response = await fetchImpl(XAI_OAUTH_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'roomote',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: snapshot.refresh,
        client_id: clientId,
      }).toString(),
    });

    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch {
      bodyText = '';
    }

    let tokens: Partial<TokenResponse> = {};
    if (bodyText) {
      try {
        tokens = JSON.parse(bodyText) as Partial<TokenResponse>;
      } catch {
        tokens = {};
      }
    }

    if (!response.ok) {
      const detail =
        tokens.error_description ??
        tokens.error ??
        `xAI token refresh failed: ${response.status}`;
      throw new Error(
        tokens.error
          ? `xAI token refresh failed: ${response.status} ${tokens.error}`
          : detail.startsWith('xAI token refresh failed:')
            ? detail
            : `xAI token refresh failed: ${response.status}`,
      );
    }

    if (!tokens.access_token) {
      throw new Error('xAI token refresh returned no access_token.');
    }

    httpResult = { ok: true, tokens: tokens as TokenResponse };
  } catch (error) {
    httpResult = {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  const writePhase: { record: XaiSubscriptionRecord | null } = {
    record: null,
  };

  await withXaiSubscriptionLock(executor, 'both', async (tx) => {
    const current = await loadRecord(tx);

    if (
      !current ||
      current.status !== 'connected' ||
      current.refresh !== snapshot.refresh
    ) {
      writePhase.record = current?.status === 'connected' ? current : null;
      return;
    }

    if (httpResult.ok) {
      writePhase.record = await saveXaiSubscription(
        httpResult.tokens,
        tx,
        current,
      );
      return;
    }

    const message = httpResult.error.message;

    if (isTerminalXaiRefreshFailure(httpResult.error)) {
      const errored: XaiSubscriptionRecord = {
        ...current,
        status: 'error',
        error: message,
        updatedAt: new Date().toISOString(),
      };
      await persistRecord(tx, errored);
      return;
    }

    if (current.expires > now) {
      writePhase.record = current;
    }
  });

  if (!writePhase.record || writePhase.record.status !== 'connected') {
    return null;
  }

  return toPublicAccessToken(writePhase.record);
}

export async function startXaiDeviceAuth(
  fetchImpl: typeof fetch = fetch,
  options: {
    executor?: DatabaseOrTransaction;
    now?: number;
  } = {},
): Promise<{
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  intervalMs: number;
  expiresInMs: number;
}> {
  const executor = options.executor ?? db;
  const now = options.now ?? Date.now();
  const clientId = resolveXaiOAuthClientId();
  const claimId = randomUUID();
  const provisionalExpiresAt = now + 15 * 60 * 1000;

  await withDeviceAuthLock(executor, async (tx) => {
    await persistPendingDeviceFlow(tx, {
      claimId,
      expiresAt: provisionalExpiresAt,
      startedAt: new Date(now).toISOString(),
    });
  });

  const response = await fetchImpl(XAI_OAUTH_DEVICE_CODE_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': 'roomote',
    },
    body: new URLSearchParams({
      client_id: clientId,
      scope: XAI_OAUTH_SCOPE,
    }).toString(),
  });

  if (!response.ok) {
    await withDeviceAuthLock(executor, async (tx) => {
      const pending = await loadPendingDeviceFlow(tx);
      if (pending?.claimId === claimId) {
        await clearPendingDeviceFlow(tx);
      }
    });
    throw new Error(
      `Failed to initiate xAI device authorization: ${response.status}`,
    );
  }

  const data = (await response.json()) as DeviceCodeResponse;
  const expiresInMs = Math.max(data.expires_in ?? 900, 1) * 1000;
  const result = {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl:
      data.verification_uri_complete ??
      data.verification_uri ??
      XAI_OAUTH_DEVICE_VERIFICATION_URL,
    intervalMs: Math.max(data.interval ?? 5, 1) * 1000,
    expiresInMs,
  };

  let registered = false;
  await withDeviceAuthLock(executor, async (tx) => {
    const pending = await loadPendingDeviceFlow(tx);
    if (!pending || pending.claimId !== claimId) {
      return;
    }
    await persistPendingDeviceFlow(tx, {
      claimId,
      deviceCode: result.deviceCode,
      expiresAt: now + expiresInMs,
      startedAt: pending.startedAt,
    });
    registered = true;
  });

  if (!registered) {
    throw new Error(SUPERSEDED_DEVICE_FLOW_ERROR);
  }

  return result;
}

export type XaiDevicePollResult =
  | { status: 'pending'; intervalMs?: number }
  | { status: 'success'; record: XaiSubscriptionRecord }
  | { status: 'failed'; error: string };

export async function pollXaiDeviceAuth(
  input: { deviceCode: string },
  options: {
    executor?: DatabaseOrTransaction;
    fetchImpl?: typeof fetch;
    now?: number;
  } = {},
): Promise<XaiDevicePollResult> {
  const executor = options.executor ?? db;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const clientId = resolveXaiOAuthClientId();

  const pendingBefore = await loadPendingDeviceFlow(executor);
  if (!isActivePendingDeviceFlow(pendingBefore, input.deviceCode, now)) {
    return {
      status: 'failed',
      error: SUPERSEDED_DEVICE_FLOW_ERROR,
    };
  }

  const response = await fetchImpl(XAI_OAUTH_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': 'roomote',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: clientId,
      device_code: input.deviceCode,
    }).toString(),
  });

  let data: TokenResponse;
  try {
    data = (await response.json()) as TokenResponse;
  } catch {
    return {
      status: 'failed',
      error: `xAI device authorization failed: ${response.status}`,
    };
  }

  if (data.access_token) {
    if (!data.refresh_token) {
      return {
        status: 'failed',
        error: 'xAI device authorization returned no refresh_token.',
      };
    }

    let result: XaiDevicePollResult = {
      status: 'failed',
      error: SUPERSEDED_DEVICE_FLOW_ERROR,
    };

    await withXaiSubscriptionLock(executor, 'both', async (tx) => {
      const pending = await loadPendingDeviceFlow(tx);
      if (!isActivePendingDeviceFlow(pending, input.deviceCode, now)) {
        return;
      }

      const record = await saveXaiSubscription(data, tx);
      await clearPendingDeviceFlow(tx);
      result = { status: 'success', record };
    });

    return result;
  }

  const pendingAfter = await loadPendingDeviceFlow(executor);
  if (!isActivePendingDeviceFlow(pendingAfter, input.deviceCode, now)) {
    return {
      status: 'failed',
      error: SUPERSEDED_DEVICE_FLOW_ERROR,
    };
  }

  if (data.error === 'authorization_pending') {
    return { status: 'pending' };
  }

  if (data.error === 'slow_down') {
    return {
      status: 'pending',
      intervalMs:
        typeof data.interval === 'number' && data.interval > 0
          ? data.interval * 1000
          : XAI_POLL_SLOW_DOWN_MS,
    };
  }

  if (data.error === 'expired_token') {
    await withDeviceAuthLock(executor, async (tx) => {
      const pending = await loadPendingDeviceFlow(tx);
      if (isActivePendingDeviceFlow(pending, input.deviceCode, now)) {
        await clearPendingDeviceFlow(tx);
      }
    });
    return {
      status: 'failed',
      error: 'xAI device authorization code expired. Restart the connection.',
    };
  }

  if (data.error === 'access_denied') {
    await withDeviceAuthLock(executor, async (tx) => {
      const pending = await loadPendingDeviceFlow(tx);
      if (isActivePendingDeviceFlow(pending, input.deviceCode, now)) {
        await clearPendingDeviceFlow(tx);
      }
    });
    return {
      status: 'failed',
      error: 'xAI device authorization was denied.',
    };
  }

  if (!response.ok && !data.error) {
    return {
      status: 'failed',
      error: `xAI device authorization failed: ${response.status}`,
    };
  }

  return {
    status: 'failed',
    error:
      data.error_description ??
      (data.error
        ? `xAI device authorization failed: ${data.error}`
        : 'xAI device authorization returned no access token.'),
  };
}

export const XAI_SUBSCRIPTION_INTERNAL = {
  secretName: XAI_SUBSCRIPTION_SECRET_NAME,
  pendingSecretName: XAI_SUBSCRIPTION_PENDING_SECRET_NAME,
  defaultAccessTokenTtlMs: XAI_DEFAULT_ACCESS_TOKEN_TTL_MS,
  tokenEndpoint: XAI_OAUTH_TOKEN_ENDPOINT,
  supersededDeviceFlowError: SUPERSEDED_DEVICE_FLOW_ERROR,
};
