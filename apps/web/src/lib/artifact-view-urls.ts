export function getArtifactViewUrl(
  origin: string,
  taskId: string,
  path: string,
  version: number,
): string {
  const search = new URLSearchParams({ path, v: String(version) });
  return `${origin}/task/${encodeURIComponent(taskId)}/artifacts?${search}`;
}

export type ArtifactViewOwner = { taskId: string } | { sessionId: string };

export function getStandaloneArtifactViewUrl(
  origin: string,
  owner: ArtifactViewOwner,
  path: string,
  version: number,
): string {
  const ownerPath =
    'taskId' in owner
      ? `task/${encodeURIComponent(owner.taskId)}`
      : `session/${encodeURIComponent(owner.sessionId)}`;
  const search = new URLSearchParams({ path, v: String(version) });
  return `${origin}/artifacts/${ownerPath}?${search}`;
}

export function getSessionArtifactViewUrl(
  origin: string,
  sessionId: string,
  path: string,
  version: number,
): string {
  const search = new URLSearchParams({ artifact: path, v: String(version) });
  return `${origin}/sessions/${encodeURIComponent(sessionId)}?${search}`;
}

export function getSessionTaskArtifactViewUrl(
  origin: string,
  sessionId: string,
  taskId: string,
  path: string,
  version: number,
): string {
  const search = new URLSearchParams({
    panel: 'artifacts',
    artifact: path,
    artifactTask: taskId,
    v: String(version),
  });
  return `${origin}/sessions/${encodeURIComponent(sessionId)}?${search}`;
}

export function getSessionArtifactsViewUrl(
  origin: string,
  sessionId: string,
): string {
  return `${origin}/sessions/${encodeURIComponent(sessionId)}?panel=artifacts`;
}

export type SessionArtifactSelection = {
  path: string;
  taskId?: string;
  version?: number;
};

export function parseSessionArtifactSearchParams(
  searchParams: URLSearchParams,
): SessionArtifactSelection | null {
  const path = searchParams.get('artifact');
  if (!path) return null;

  const rawVersion = searchParams.get('v');
  const version = rawVersion === null ? Number.NaN : Number(rawVersion);
  const taskId = searchParams.get('artifactTask') || undefined;
  return Number.isInteger(version) && version > 0
    ? { path, ...(taskId ? { taskId } : {}), version }
    : { path, ...(taskId ? { taskId } : {}) };
}

export function hasSessionArtifactsSearchParams(
  searchParams: URLSearchParams,
): boolean {
  return (
    searchParams.get('panel') === 'artifacts' ||
    parseSessionArtifactSearchParams(searchParams) !== null
  );
}
