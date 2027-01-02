export const PRODUCT_NAME = 'Roomote';
export const PRODUCT_NAME_ROUTER = `${PRODUCT_NAME} Router`;
export const ROOMOTE_REPOSITORY_NAME = 'Roomote';
export const DISTRIBUTION_GITHUB_REPOSITORY = 'kongyo2/Roomote';

export const TASK_TIMEOUT_MS = 60 * 60 * 1_000;

export const DEFAULT_KEEPALIVE_MS = 30 * 60 * 1_000;

export const DEFAULT_KEEPALIVE_DEV_MS = 30 * 60 * 1_000;

export const DEFAULT_DELEGATED_KEEPALIVE_MS = 30 * 60 * 1_000;

export const DEFAULT_AUTOMATION_KEEPALIVE_MS = 60 * 1_000;

export const DEFAULT_MAINTENANCE_KEEPALIVE_MS = 5 * 60 * 1_000;

export const ALL_REPOSITORIES = '__all_repositories__';
export const NO_REPOSITORIES = '__no_repositories__';
export const FAST_EXECUTION = '__fast__';

export function isFastAgentLaunchTargetSentinel(
  environmentId: string | null | undefined,
): boolean {
  return (
    environmentId === ALL_REPOSITORIES ||
    environmentId === NO_REPOSITORIES ||
    environmentId === FAST_EXECUTION
  );
}

export function resolveFastAgentLaunchWorkspace(
  environmentId: string | null | undefined,
  fallbackRepo: string = ALL_REPOSITORIES,
): { repo: string; environmentId?: string } {
  if (environmentId === NO_REPOSITORIES) {
    return { repo: NO_REPOSITORIES };
  }
  if (environmentId && !isFastAgentLaunchTargetSentinel(environmentId)) {
    return { repo: fallbackRepo, environmentId };
  }
  return { repo: fallbackRepo };
}
export const HAS_PULL_REQUEST_FILTER_VALUE = '__has_pr__';

export const AUTO_RESOLVE_CONFLICTS_LABEL = 'roomote:auto-resolve-conflicts';

export const DEFAULT_CONFLICT_SCAN_LOOKBACK_DAYS = 7;

export const CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS_OPTIONS = [
  1, 3, 7, 14,
] as const;

export type ConflictResolverMaxPrAgeDays =
  (typeof CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS_OPTIONS)[number];

export const DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS: ConflictResolverMaxPrAgeDays = 7;

export function isConflictResolverMaxPrAgeDays(
  value: number,
): value is ConflictResolverMaxPrAgeDays {
  return (
    CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS_OPTIONS as readonly number[]
  ).includes(value);
}

export const CONFLICT_RESOLUTION_COMMENT_MARKER =
  '<!-- roomote-conflict-resolution -->';

export const MERGEABILITY_RETRY_INTERVAL_MINUTES = 15;

export const MERGEABILITY_MAX_ATTEMPTS = 8;

export function getGitHubAppBotLogin(slug: string): string {
  return `${slug}[bot]`;
}

export function getGitHubAppMention(slug: string): string {
  return `@${slug}`;
}

export function getGitHubFollowUpMention(
  slug: string,
  roomoteMentionEnabled: boolean,
): string {
  return roomoteMentionEnabled ? '@roomote' : getGitHubAppMention(slug);
}

export const PR_BODY_ATTRIBUTION_START_MARKER =
  '<!-- roomote:pr-attribution:start -->';
export const PR_BODY_ATTRIBUTION_END_MARKER =
  '<!-- roomote:pr-attribution:end -->';
const PR_BODY_ATTRIBUTION_INLINE_PREFIX = '&#8203;';

export type PrBodyAttributionMarkerMatch = {
  start: number;
  end: number;
  lineStart: number;
  lineEnd: number;
};

export function findPrBodyAttributionMarkers(
  body: string,
): PrBodyAttributionMarkerMatch | null {
  const startMarker = body.indexOf(PR_BODY_ATTRIBUTION_START_MARKER);
  if (startMarker === -1) {
    return null;
  }

  const start = startMarker + PR_BODY_ATTRIBUTION_START_MARKER.length;
  const end = body.indexOf(PR_BODY_ATTRIBUTION_END_MARKER, start);
  if (end === -1 || body.slice(start, end).includes('\n')) {
    return null;
  }

  const lineStart = body.lastIndexOf('\n', startMarker - 1) + 1;
  if (
    !/^[ \t]*>[ \t]*(?:(?:&(?:amp;)?#8203;)|\u200B)?$/u.test(
      body.slice(lineStart, startMarker),
    )
  ) {
    return null;
  }

  return {
    start,
    end,
    lineStart,
    lineEnd:
      body.indexOf('\n', end) === -1 ? body.length : body.indexOf('\n', end),
  };
}

export function formatPrBodyAttribution(
  provenance: string,
  instruction: string,
): string {
  return `> ${PR_BODY_ATTRIBUTION_INLINE_PREFIX}${PR_BODY_ATTRIBUTION_START_MARKER}${provenance}${PR_BODY_ATTRIBUTION_END_MARKER} ${instruction}`;
}

export function prependPrBodyAttribution(body: string, line: string): string {
  let content = body.trimStart();
  while (content) {
    const markers = findPrBodyAttributionMarkers(content);
    if (!markers || content.slice(0, markers.lineStart).trim()) break;
    content = content.slice(markers.lineEnd).trimStart();
  }
  return content ? `${line}\n\n${content}` : line;
}

export function findPrBodyAttributionLine(body: string): string | null {
  const markers = findPrBodyAttributionMarkers(body);
  return markers ? `> ${body.slice(markers.start, markers.end)}` : null;
}

export function preservePrBodyAttribution(
  body: string,
  existingBody: string,
): string {
  const current = findPrBodyAttributionMarkers(body);
  const existing = findPrBodyAttributionMarkers(existingBody);
  if (!current || !existing) {
    return body;
  }

  return `${body.slice(0, current.start)}${existingBody.slice(existing.start, existing.end)}${body.slice(current.end)}`;
}

export function normalizePrBodyAttributionAppMention(
  body: string,
  githubAppSlug: string,
  roomoteMentionEnabled = false,
): string {
  const normalizedSlug = githubAppSlug.trim();

  if (!normalizedSlug) {
    return body;
  }

  const mention = getGitHubFollowUpMention(
    normalizedSlug,
    roomoteMentionEnabled,
  );
  const markers = findPrBodyAttributionMarkers(body);
  if (!markers) {
    return body;
  }

  const line = body.slice(markers.lineStart, markers.lineEnd);
  const rewrittenLine = line.replace(
    /(mention(?:ing)?\s+)@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)/g,
    `$1${mention}`,
  );

  if (rewrittenLine === line) {
    return body;
  }

  return `${body.slice(0, markers.lineStart)}${rewrittenLine}${body.slice(markers.lineEnd)}`;
}

export function rewritePrBodyAttribution(
  body: string,
  displayName: string | null,
): string {
  const markers = findPrBodyAttributionMarkers(body);
  if (!markers) {
    return body;
  }

  const normalizedDisplayName = displayName?.trim().replace(/[\r\n]+/g, ' ');
  const provenance = normalizedDisplayName
    ? `Opened on behalf of ${normalizedDisplayName}.`
    : 'Created by Roomote.';

  return `${body.slice(0, markers.start)}${provenance}${body.slice(markers.end)}`;
}

export function matchesRoomoteGitHubLogin(
  login: string,
  githubAppSlug?: string | null,
): boolean {
  const normalizedLogin = login.toLowerCase();
  const normalizedSlug = githubAppSlug?.trim().toLowerCase();

  if (!normalizedSlug) {
    return false;
  }

  return (
    normalizedLogin === getGitHubAppBotLogin(normalizedSlug) ||
    normalizedLogin === `app/${normalizedSlug}`
  );
}
