import { upsertSourceControlPullRequestFactFromWebhook } from '@roomote/sdk/server';
import type { SourceControlProvider } from '@roomote/types';

import { toHostFromUrl } from './utils';

export function scheduleSourceControlPullRequestFactSync(params: {
  provider: SourceControlProvider;
  repositoryFullName: string;
  pullRequest: {
    number: number;
    externalId?: number | null;
    title: string;
    url: string;
    authorLogin?: string | null;
    body?: string | null;
    labels?: string[] | null;
    state: 'closed' | 'merged';
    createdAt?: string | null;
    updatedAt?: string | null;
    mergedAt?: string | null;
  };
}): void {
  const nowIso = new Date().toISOString();
  const { pullRequest } = params;

  const mergedAt =
    pullRequest.state === 'merged'
      ? (toValidIsoString(pullRequest.mergedAt) ??
        toValidIsoString(pullRequest.updatedAt) ??
        nowIso)
      : null;
  const updatedAt =
    toValidIsoString(pullRequest.updatedAt) ?? mergedAt ?? nowIso;
  const createdAt = toValidIsoString(pullRequest.createdAt) ?? updatedAt;

  upsertSourceControlPullRequestFactFromWebhook({
    provider: params.provider,
    repositoryFullName: params.repositoryFullName,
    host: toHostFromUrl(pullRequest.url),
    pullRequest: {
      authorLogin: pullRequest.authorLogin ?? null,
      body: pullRequest.body ?? null,
      labels: pullRequest.labels ?? null,
      closedAt: mergedAt ?? updatedAt,
      createdAt,
      externalPullRequestId: pullRequest.externalId ?? pullRequest.number,
      mergedAt,
      number: pullRequest.number,
      state: pullRequest.state,
      title: pullRequest.title,
      updatedAt,
      url: pullRequest.url,
    },
  }).catch((error) =>
    console.warn(
      `[scheduleSourceControlPullRequestFactSync] Failed to upsert ${params.provider} PR fact for ${params.repositoryFullName}#${pullRequest.number}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ),
  );
}

export function toValidIsoString(
  value: string | null | undefined,
): string | null {
  if (!value) {
    return null;
  }

  const direct = new Date(value);

  if (!Number.isNaN(direct.getTime())) {
    return direct.toISOString();
  }

  const gitLabStyle = value.match(
    /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/,
  );

  if (gitLabStyle) {
    const parsed = new Date(`${gitLabStyle[1]}T${gitLabStyle[2]}Z`);

    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }

  return null;
}

export function toValidDate(value: string | null | undefined): Date | null {
  const iso = toValidIsoString(value);
  return iso ? new Date(iso) : null;
}
