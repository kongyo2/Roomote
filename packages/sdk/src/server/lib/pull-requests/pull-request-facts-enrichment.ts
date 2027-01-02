import {
  and,
  db,
  eq,
  isNull,
  lt,
  or,
  pullRequestFacts,
  repositories,
  sql,
} from '@roomote/db/server';

import {
  readSourceControlPullRequestEnrichment,
  totalPullRequestLineChanges,
  type PullRequestEnrichment,
} from './source-control-pull-request-enrichment';
import type {
  FetchImpl,
  RepositoryRow,
} from './source-control-pull-request-shared';

const LOG_PREFIX = '[pullRequestFactsEnrichment]';

const ENRICHMENT_BUDGET_PER_PASS = 40;
const ENRICHMENT_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
export const STORED_CHANGED_FILE_CAP = 40;

function isRateLimitError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const status =
    'status' in error && typeof error.status === 'number' ? error.status : null;
  return (
    status === 403 ||
    status === 429 ||
    /Source control API request failed: (?:403|429)\b/.test(error.message)
  );
}

type EnrichmentCandidate = {
  id: string;
  prNumber: number;
  updatedAtRemote: Date;
  repository: RepositoryRow;
};

async function selectEnrichmentCandidates(
  now: Date,
  limit: number,
): Promise<EnrichmentCandidate[]> {
  const retryBefore = new Date(now.getTime() - ENRICHMENT_RETRY_AFTER_MS);
  const rows = await db
    .select({
      id: pullRequestFacts.id,
      prNumber: pullRequestFacts.prNumber,
      updatedAtRemote: pullRequestFacts.updatedAtRemote,
      mergedAtRemote: pullRequestFacts.mergedAtRemote,
      repositoryId: repositories.id,
      sourceControlProvider: repositories.sourceControlProvider,
      host: repositories.host,
      installationId: repositories.installationId,
      externalRepoId: repositories.externalRepoId,
      fullName: repositories.fullName,
      htmlUrl: repositories.htmlUrl,
    })
    .from(pullRequestFacts)
    .innerJoin(repositories, eq(repositories.id, pullRequestFacts.repositoryId))
    .where(
      and(
        eq(repositories.isActive, true),
        or(
          isNull(pullRequestFacts.enrichedForUpdatedAt),
          lt(
            pullRequestFacts.enrichedForUpdatedAt,
            pullRequestFacts.updatedAtRemote,
          ),
        ),
        or(
          isNull(pullRequestFacts.enrichmentFailedAt),
          lt(pullRequestFacts.enrichmentFailedAt, retryBefore),
        ),
      ),
    )
    .orderBy(
      sql`${pullRequestFacts.mergedAtRemote} DESC NULLS LAST`,
      sql`${pullRequestFacts.updatedAtRemote} DESC`,
    )
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    prNumber: row.prNumber,
    updatedAtRemote: row.updatedAtRemote,
    repository: {
      id: row.repositoryId,
      sourceControlProvider: row.sourceControlProvider,
      host: row.host,
      installationId: row.installationId,
      externalRepoId: row.externalRepoId,
      fullName: row.fullName,
      htmlUrl: row.htmlUrl,
    },
  }));
}

export async function enrichPullRequestFacts(
  params: {
    now?: Date;
    budget?: number;
    fetchImpl?: FetchImpl;
    read?: typeof readSourceControlPullRequestEnrichment;
  } = {},
): Promise<{
  attempted: number;
  enriched: number;
  failed: number;
  rateLimited: boolean;
}> {
  const now = params.now ?? new Date();
  const read = params.read ?? readSourceControlPullRequestEnrichment;
  const candidates = await selectEnrichmentCandidates(
    now,
    params.budget ?? ENRICHMENT_BUDGET_PER_PASS,
  );
  let enriched = 0;
  let failed = 0;

  for (const candidate of candidates) {
    let enrichment: PullRequestEnrichment;

    try {
      enrichment = await read({
        repository: candidate.repository,
        provider: candidate.repository.sourceControlProvider,
        prNumber: candidate.prNumber,
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
    } catch (error) {
      failed += 1;
      await db
        .update(pullRequestFacts)
        .set({ enrichmentFailedAt: now })
        .where(eq(pullRequestFacts.id, candidate.id));
      console.warn(
        `${LOG_PREFIX} ${candidate.repository.fullName}#${candidate.prNumber} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      if (isRateLimitError(error)) {
        return {
          attempted: enriched + failed,
          enriched,
          failed,
          rateLimited: true,
        };
      }
      continue;
    }

    const totals = totalPullRequestLineChanges(enrichment.files);
    await db
      .update(pullRequestFacts)
      .set({
        changedFiles: enrichment.files
          .slice(0, STORED_CHANGED_FILE_CAP)
          .map((file) => file.path),
        changedFileCount: enrichment.files.length,
        filesCapped: enrichment.filesTruncated,
        reviewsCapped: enrichment.reviewsTruncated,
        additions: totals.additions,
        deletions: totals.deletions,
        reviews: enrichment.reviews,
        enrichedAt: now,
        enrichedForUpdatedAt: candidate.updatedAtRemote,
        enrichmentFailedAt: null,
        updatedAt: now,
      })
      .where(eq(pullRequestFacts.id, candidate.id));
    enriched += 1;
  }

  if (candidates.length > 0) {
    console.log(
      `${LOG_PREFIX} enriched ${enriched}/${candidates.length} pull requests (${failed} failed)`,
    );
  }

  return { attempted: candidates.length, enriched, failed, rateLimited: false };
}
