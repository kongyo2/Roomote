import {
  Env,
  isEmailChannelEnabled,
  isRoomoteCloudEnabled,
} from '@roomote/env';

import { isAgentMailOutboundEnabled } from './agentmail-outbound-settings';
import { resolveEffectiveDeploymentEnvVars } from './model-runtime-config';

export type AgentMailRuntimeCredentials = {
  apiKey: string | null;
  webhookSecret: string | null;
  inboxId: string | null;
};

const CACHE_TTL_MS = 30_000;
const CLOUD_READ_TIMEOUT_MS = 5_000;
const CLOUD_ALLOCATE_TIMEOUT_MS = 45_000;
const CLOUD_ALLOCATE_RETRY_AFTER_MS = 15_000;

let cachedCredentials: {
  value: AgentMailRuntimeCredentials;
  expiresAtMs: number;
} | null = null;
let allocation: Promise<AgentMailRuntimeCredentials | null> | null = null;
let allocateRetryAfterMs = 0;

function getCloudDeploymentKey(): string | null {
  return Env.R_LICENSE_KEY?.trim() || null;
}

function normalizeInboxId(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized || null;
}

function readProcessEnvCredentials(): AgentMailRuntimeCredentials {
  return {
    apiKey: process.env.R_AGENTMAIL_API_KEY?.trim() || null,
    webhookSecret: process.env.R_AGENTMAIL_WEBHOOK_SECRET?.trim() || null,
    inboxId: normalizeInboxId(process.env.R_AGENTMAIL_INBOX_ID),
  };
}

function isComplete(credentials: AgentMailRuntimeCredentials): boolean {
  return Boolean(
    credentials.apiKey && credentials.inboxId && credentials.webhookSecret,
  );
}

export function isAgentMailCloudManaged(): boolean {
  return (
    isRoomoteCloudEnabled(Env.R_CLOUD_ENABLED) &&
    isEmailChannelEnabled() &&
    Boolean(getCloudDeploymentKey())
  );
}

async function requestCloudManagedCredentials(
  allocate: boolean,
): Promise<AgentMailRuntimeCredentials | null> {
  const licenseKey = getCloudDeploymentKey();
  if (!licenseKey) return null;
  const baseUrl = Env.R_LICENSE_CLOUD_BASE_URL.replace(/\/+$/, '');
  try {
    const response = await fetch(
      `${baseUrl}/api/v1/managed-email/credentials`,
      {
        method: 'POST',
        headers: {
          Authorization: `License ${licenseKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ allocate }),
        signal: AbortSignal.timeout(
          allocate ? CLOUD_ALLOCATE_TIMEOUT_MS : CLOUD_READ_TIMEOUT_MS,
        ),
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      console.warn(
        `[agentmail] Roomote Cloud could not provide email credentials (status ${response.status}, allocate=${allocate}).`,
      );
      return null;
    }
    const body = (await response.json()) as Record<string, unknown>;
    const credentials: AgentMailRuntimeCredentials = {
      apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : null,
      inboxId:
        typeof body.inboxId === 'string'
          ? normalizeInboxId(body.inboxId)
          : null,
      webhookSecret:
        typeof body.webhookSecret === 'string'
          ? body.webhookSecret.trim()
          : null,
    };
    return isComplete(credentials) ? credentials : null;
  } catch (error) {
    console.warn(
      `[agentmail] Roomote Cloud email credential request failed (allocate=${allocate}): ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function allocateCloudManagedCredentials(): Promise<AgentMailRuntimeCredentials | null> {
  if (Date.now() < allocateRetryAfterMs) return Promise.resolve(null);
  allocation ??= requestCloudManagedCredentials(true)
    .then((credentials) => {
      if (!credentials) {
        allocateRetryAfterMs = Date.now() + CLOUD_ALLOCATE_RETRY_AFTER_MS;
      }
      return credentials;
    })
    .finally(() => {
      allocation = null;
    });
  return allocation;
}

export async function resolveAgentMailRuntimeCredentials(options?: {
  allocate?: boolean;
}): Promise<AgentMailRuntimeCredentials> {
  const fromEnv = readProcessEnvCredentials();

  const nowMs = Date.now();

  if (
    cachedCredentials &&
    cachedCredentials.expiresAtMs > nowMs &&
    (!options?.allocate || isComplete(cachedCredentials.value))
  ) {
    return cachedCredentials.value;
  }

  const deploymentEnvVars = isComplete(fromEnv)
    ? {}
    : await resolveEffectiveDeploymentEnvVars();
  let value: AgentMailRuntimeCredentials = {
    apiKey:
      fromEnv.apiKey || deploymentEnvVars.R_AGENTMAIL_API_KEY?.trim() || null,
    webhookSecret:
      fromEnv.webhookSecret ||
      deploymentEnvVars.R_AGENTMAIL_WEBHOOK_SECRET?.trim() ||
      null,
    inboxId:
      fromEnv.inboxId ||
      normalizeInboxId(deploymentEnvVars.R_AGENTMAIL_INBOX_ID),
  };

  if (!isComplete(value) && isAgentMailCloudManaged()) {
    const fromCloud = options?.allocate
      ? await allocateCloudManagedCredentials()
      : await requestCloudManagedCredentials(false);
    if (fromCloud) {
      value = fromCloud;
    }
  }

  cachedCredentials = { value, expiresAtMs: Date.now() + CACHE_TTL_MS };

  return value;
}

export async function canSendAgentMailWithRuntimeCredentials(): Promise<boolean> {
  if (!(await isAgentMailOutboundEnabled())) {
    return false;
  }
  if (isAgentMailCloudManaged()) {
    return true;
  }
  const credentials = await resolveAgentMailRuntimeCredentials();
  return Boolean(credentials.apiKey && credentials.inboxId);
}

export function invalidateAgentMailRuntimeCredentialsCache(): void {
  cachedCredentials = null;
  allocateRetryAfterMs = 0;
}
