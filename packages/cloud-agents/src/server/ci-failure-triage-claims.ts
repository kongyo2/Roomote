import type { SourceControlProvider } from '@roomote/types';
import { getRedis } from '@roomote/redis';

export const CI_FAILURE_TRIAGE_CLAIM_TTL_SECONDS = 6 * 60 * 60;

export function normalizeCiFailureTriageRepositoryHost(
  host?: string | null,
): string {
  return (host ?? '').trim().toLowerCase();
}

export function buildCiFailureTriageFingerprint(params: {
  repositoryFullName: string;
  workflowName: string;
  headBranch: string;
  repositoryHost?: string | null;
  provider?: SourceControlProvider;
}): string {
  const parts = [
    params.repositoryFullName.trim().toLowerCase(),
    params.workflowName.trim().toLowerCase(),
    params.headBranch.trim().toLowerCase(),
  ];
  const host =
    params.provider === 'github'
      ? ''
      : normalizeCiFailureTriageRepositoryHost(params.repositoryHost);
  if (host) {
    parts.unshift(host);
  }
  return parts.join('::');
}

export function buildCiFailureTriageClaimKey(params: {
  provider: SourceControlProvider;
  fingerprint: string;
}): string {
  return `ci-failure-triage:${params.provider}:active:${params.fingerprint}`;
}

export function buildCiFailureTriageRepoClaimKey(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  repositoryHost?: string | null;
}): string {
  const fullName = params.repositoryFullName.trim().toLowerCase();
  const host =
    params.provider === 'github'
      ? ''
      : normalizeCiFailureTriageRepositoryHost(params.repositoryHost);
  return host
    ? `ci-failure-triage:${params.provider}:active-repo:${host}:${fullName}`
    : `ci-failure-triage:${params.provider}:active-repo:${fullName}`;
}

export function buildCiFailureTriageDebounceKey(params: {
  provider: SourceControlProvider;
  repositoryId: string;
}): string {
  return `ci-failure-triage:${params.provider}:debounce:${params.repositoryId}`;
}

export async function tryClaimCiFailureTriageFingerprint(params: {
  provider: SourceControlProvider;
  fingerprint: string;
  marker: string;
}): Promise<boolean> {
  const redis = getRedis();
  const result = await redis.set(
    buildCiFailureTriageClaimKey({
      provider: params.provider,
      fingerprint: params.fingerprint,
    }),
    params.marker,
    'EX',
    CI_FAILURE_TRIAGE_CLAIM_TTL_SECONDS,
    'NX',
  );
  return result === 'OK';
}

export async function tryClaimCiFailureTriageRepo(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  repositoryHost?: string | null;
  marker: string;
}): Promise<boolean> {
  const redis = getRedis();
  const result = await redis.set(
    buildCiFailureTriageRepoClaimKey({
      provider: params.provider,
      repositoryFullName: params.repositoryFullName,
      repositoryHost: params.repositoryHost,
    }),
    params.marker,
    'EX',
    CI_FAILURE_TRIAGE_CLAIM_TTL_SECONDS,
    'NX',
  );
  return result === 'OK';
}

export async function releaseCiFailureTriageFingerprint(params: {
  provider: SourceControlProvider;
  fingerprint: string;
}): Promise<void> {
  const redis = getRedis();
  await redis.del(
    buildCiFailureTriageClaimKey({
      provider: params.provider,
      fingerprint: params.fingerprint,
    }),
  );
}

export async function releaseCiFailureTriageRepo(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  repositoryHost?: string | null;
}): Promise<void> {
  const redis = getRedis();
  await redis.del(
    buildCiFailureTriageRepoClaimKey({
      provider: params.provider,
      repositoryFullName: params.repositoryFullName,
      repositoryHost: params.repositoryHost,
    }),
  );
}

export async function tryClaimCiFailureTriageInvestigation(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  repositoryHost?: string | null;
  fingerprint: string;
  marker: string;
}): Promise<boolean> {
  const repoClaimed = await tryClaimCiFailureTriageRepo({
    provider: params.provider,
    repositoryFullName: params.repositoryFullName,
    repositoryHost: params.repositoryHost,
    marker: params.marker,
  });
  if (!repoClaimed) {
    return false;
  }

  const fingerprintClaimed = await tryClaimCiFailureTriageFingerprint({
    provider: params.provider,
    fingerprint: params.fingerprint,
    marker: params.marker,
  });
  if (!fingerprintClaimed) {
    await releaseCiFailureTriageRepo({
      provider: params.provider,
      repositoryFullName: params.repositoryFullName,
      repositoryHost: params.repositoryHost,
    });
    return false;
  }

  return true;
}

export async function releaseCiFailureTriageInvestigation(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  repositoryHost?: string | null;
  fingerprint: string;
}): Promise<void> {
  await Promise.all([
    releaseCiFailureTriageFingerprint({
      provider: params.provider,
      fingerprint: params.fingerprint,
    }),
    releaseCiFailureTriageRepo({
      provider: params.provider,
      repositoryFullName: params.repositoryFullName,
      repositoryHost: params.repositoryHost,
    }),
  ]);
}
