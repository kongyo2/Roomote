type GitHubRepoReference = {
  owner: string;
  repo: string;
};

const OWNER_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const REPO_PATTERN = /^[a-zA-Z0-9._-]{1,100}$/;

export function parseGitHubRepoReference(
  value: string,
): GitHubRepoReference | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  let path = trimmed;

  const urlMatch = trimmed.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i,
  );

  if (urlMatch?.[1]) {
    path = urlMatch[1];
  } else if (/^(?:https?:\/\/|www\.)/i.test(trimmed)) {
    return null;
  }

  const withoutFragment = path.split('#')[0] ?? '';
  const withoutQuery = withoutFragment.split('?')[0] ?? '';
  const segments = withoutQuery.split('/').filter(Boolean);

  const owner = segments[0];
  const repo = segments[1]?.replace(/\.git$/i, '');

  if (!owner || !repo) {
    return null;
  }

  if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo)) {
    return null;
  }

  return { owner, repo };
}
