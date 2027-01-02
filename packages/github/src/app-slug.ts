import { Env } from '@roomote/env';

export type ConfiguredGitHubAppSlugCache = {
  value: string | null;
  expiresAt: number;
};

let configuredAppSlugCache: ConfiguredGitHubAppSlugCache | null = null;

export function getConfiguredGitHubAppSlugCache(): ConfiguredGitHubAppSlugCache | null {
  return configuredAppSlugCache;
}

export function setConfiguredGitHubAppSlugCache(
  cache: ConfiguredGitHubAppSlugCache | null,
): void {
  configuredAppSlugCache = cache;
}

export function getEffectiveGitHubAppSlug(): string {
  return configuredAppSlugCache?.value ?? Env.R_GITHUB_APP_SLUG;
}

export function parseAdditionalGitHubAppSlugs(
  value: string | null | undefined,
): string[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((slug) => slug.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function getEffectiveGitHubAppSlugs(): string[] {
  return parseAdditionalGitHubAppSlugs(
    [getEffectiveGitHubAppSlug(), Env.R_GITHUB_ADDITIONAL_APP_SLUGS].join(','),
  );
}
