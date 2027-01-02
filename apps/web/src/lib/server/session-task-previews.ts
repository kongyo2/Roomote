import { resolveEffectivePreviewRuntimeConfig } from '@roomote/db/server';
import {
  appendInitialPath,
  getPrimaryPortName,
  isExitedRunStatus,
  SYSTEM_PORT_NAMES,
  type RunStatus,
} from '@roomote/types';

import { buildTaskPreviewUrls } from '@/lib/preview-urls';

import { Env } from './env';

export type SessionTaskPreview = {
  serviceName: string;
  url: string;
  isPrimary: boolean;
  runId: number;
};

type SessionPreviewProxyConfig = {
  previewProxyBaseUrl: string | null;
  previewProxySubdomainSuffix: string | null;
};

export async function getSessionPreviewProxyConfig(): Promise<SessionPreviewProxyConfig> {
  const resolvedConfig = await resolveEffectivePreviewRuntimeConfig({
    runtimeEnv: process.env,
    defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
    defaultPreviewDomains: Env.PREVIEW_DOMAINS,
  });

  return {
    previewProxyBaseUrl: resolvedConfig.effective.previewProxyBaseUrl ?? null,
    previewProxySubdomainSuffix:
      resolvedConfig.effective.previewProxySubdomainSuffix ?? null,
  };
}

type SessionPreviewRunFields = {
  id: number;
  status: RunStatus;
  machineDomain: string | null;
  machineDomains: Record<string, string> | null;
  initialPaths: Record<string, string> | null;
  primaryPortName: string | null;
  sleepRequestedAt: Date | null;
  snapshotRequestedAt: Date | null;
  snapshotCreatedAt: Date | null;
  snapshotFailedAt: Date | null;
  snapshotId: string | null;
};

function isRunAsleep(run: SessionPreviewRunFields): boolean {
  const isGoingToSleep =
    (!!run.sleepRequestedAt || !!run.snapshotRequestedAt) &&
    !run.snapshotCreatedAt &&
    !run.snapshotFailedAt;

  return isGoingToSleep || !!run.snapshotId;
}

export function buildSessionTaskPreviews(
  taskId: string,
  run: SessionPreviewRunFields | null | undefined,
  config: SessionPreviewProxyConfig,
): SessionTaskPreview[] {
  if (!run?.machineDomains) return [];
  if (isExitedRunStatus(run.status) || isRunAsleep(run)) return [];

  const previewUrls = buildTaskPreviewUrls(
    taskId,
    run.machineDomains,
    config.previewProxyBaseUrl,
    config.previewProxySubdomainSuffix,
  );
  if (!previewUrls) return [];

  const primaryPortName = getPrimaryPortName(
    run.machineDomain,
    run.machineDomains,
    run.primaryPortName,
  );

  return Object.entries(previewUrls)
    .filter(([portName]) => !SYSTEM_PORT_NAMES.has(portName.toUpperCase()))
    .map(([portName, url]) => ({
      serviceName: portName,
      url: appendInitialPath(url, run.initialPaths?.[portName] ?? null),
      isPrimary: portName === primaryPortName,
      runId: run.id,
    }))
    .sort((left, right) => Number(right.isPrimary) - Number(left.isPrimary));
}
