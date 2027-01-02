const DYNAMIC_ROUTE_MATCHERS: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /^\/settings\/environments\/[^/]+\/edit$/,
    replacement: '/settings/environments/[environmentId]/edit',
  },
  {
    pattern: /^\/settings\/cloud-projects\/projects\/[^/]+\/edit$/,
    replacement: '/settings/cloud-projects/projects/[environmentId]/edit',
  },
  { pattern: /^\/invite\/[^/]+$/, replacement: '/invite/[token]' },
  { pattern: /^\/sign-in(\/.*)?$/, replacement: '/sign-in' },
];

const SETUP_TELEMETRY_STEPS = new Set([
  'welcome',
  'email-account',
  'email-password',
  'auth-provider',
  'auth-env-vars',
  'inference',
  'env-vars',
  'invoke',
]);

const UUID_SEGMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
const ID_LIKE_SEGMENT = /^(?=.*\d)[a-z0-9_-]{8,}$/i;

function redactSegment(segment: string): string {
  if (
    UUID_SEGMENT.test(segment) ||
    NUMERIC_SEGMENT.test(segment) ||
    ID_LIKE_SEGMENT.test(segment)
  ) {
    return '[id]';
  }
  return segment;
}

function normalizeTaskPath(pathname: string): string | null {
  const match = pathname.match(/^\/task\/[^/]+(\/.*)?$/);
  if (!match) {
    return null;
  }

  const rest = match[1] ?? '';
  if (rest.startsWith('/artifacts')) {
    return '/task/[taskId]/artifacts/[path]';
  }
  if (rest.startsWith('/previews')) {
    return '/task/[taskId]/previews/[segments]';
  }

  const restSegments = rest.split('/').filter(Boolean).map(redactSegment);
  return ['/task/[taskId]', ...restSegments].join('/');
}

function normalizeArtifactPath(pathname: string): string | null {
  const match = pathname.match(/^\/artifacts\/(task|session)\/[^/]+$/);
  if (!match) {
    return null;
  }

  return match[1] === 'task'
    ? '/artifacts/task/[taskId]'
    : '/artifacts/session/[sessionId]';
}

function normalizeSessionPath(pathname: string): string | null {
  return /^\/sessions\/[^/]+$/.test(pathname) ? '/sessions/[sessionId]' : null;
}

export interface NormalizedPath {
  path: string;
  search?: string;
}

export function normalizePath(
  rawPathname: string,
  rawSearch?: string,
): NormalizedPath {
  const pathname = rawPathname.split('?')[0] ?? '/';

  let path: string | null =
    normalizeTaskPath(pathname) ??
    normalizeArtifactPath(pathname) ??
    normalizeSessionPath(pathname);

  if (path === null) {
    for (const matcher of DYNAMIC_ROUTE_MATCHERS) {
      if (matcher.pattern.test(pathname)) {
        path = matcher.replacement;
        break;
      }
    }
  }

  if (path === null) {
    path =
      '/' + pathname.split('/').filter(Boolean).map(redactSegment).join('/');
  }

  const step =
    path === '/setup' ? new URLSearchParams(rawSearch).get('step') : null;
  return step && SETUP_TELEMETRY_STEPS.has(step)
    ? { path, search: `step=${step}` }
    : { path };
}
