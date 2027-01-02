import { Env } from '@roomote/env';

const skippedRepos: Set<string> = new Set(
  (Env.GITHUB_AUTOMATED_SKIP_REPOS ?? '')
    .split(',')
    .map((repo) => repo.trim().toLowerCase())
    .filter(Boolean),
);

const skippedOwners: Set<string> = new Set(
  (Env.GITHUB_AUTOMATED_SKIP_OWNERS ?? '')
    .split(',')
    .map((owner) => owner.trim().toLowerCase())
    .filter(Boolean),
);

export function isRepoSkipped(repoFullName: string): boolean {
  const normalizedRepoFullName = repoFullName.toLowerCase();

  if (skippedRepos.has(normalizedRepoFullName)) {
    return true;
  }

  const [owner] = normalizedRepoFullName.split('/');

  return Boolean(owner && skippedOwners.has(owner));
}
