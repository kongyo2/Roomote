import { resolveDeploymentEnvVar } from '@roomote/db/server';

import {
  getConfiguredGitHubAppSlugCache,
  getEffectiveGitHubAppSlug,
  setConfiguredGitHubAppSlugCache,
} from './app-slug';

const CONFIGURED_APP_SLUG_CACHE_TTL_MS = 60_000;

export async function resolveConfiguredGitHubAppSlug(): Promise<string> {
  const cache = getConfiguredGitHubAppSlugCache();

  if (cache?.value && cache.expiresAt > Date.now()) {
    return getEffectiveGitHubAppSlug();
  }

  try {
    const slug = await resolveDeploymentEnvVar('R_GITHUB_APP_SLUG');

    setConfiguredGitHubAppSlugCache({
      value: slug,
      expiresAt: Date.now() + CONFIGURED_APP_SLUG_CACHE_TTL_MS,
    });
  } catch (error) {
    console.warn(
      `[resolveConfiguredGitHubAppSlug] falling back to the last known app slug: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return getEffectiveGitHubAppSlug();
}

export async function resolveConfiguredGitHubAppSlugIfConfigured(): Promise<
  string | null
> {
  const cache = getConfiguredGitHubAppSlugCache();

  if (cache?.value && cache.expiresAt > Date.now()) {
    return cache.value;
  }

  try {
    const slug = await resolveDeploymentEnvVar('R_GITHUB_APP_SLUG');

    setConfiguredGitHubAppSlugCache({
      value: slug,
      expiresAt: Date.now() + CONFIGURED_APP_SLUG_CACHE_TTL_MS,
    });

    return slug;
  } catch (error) {
    console.warn(
      `[resolveConfiguredGitHubAppSlugIfConfigured] leaving body-owned mentions alone after slug resolution failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    const lastKnown = getConfiguredGitHubAppSlugCache()?.value;
    if (lastKnown) {
      return lastKnown;
    }

    const processSlug = process.env.R_GITHUB_APP_SLUG?.trim();
    return processSlug || null;
  }
}
