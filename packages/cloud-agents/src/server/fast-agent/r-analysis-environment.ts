import { type EnvironmentConfig } from '@roomote/types';
import type { RoutableEnvironment } from '../available-environments';
import {
  getRecipeControlAdapter,
  type EnvironmentRecipeControlAdapter,
} from '../environment-recipes';

export function isConfiguredEnvironmentId(
  environmentId: string | null | undefined,
  environments: RoutableEnvironment[],
): environmentId is string {
  return Boolean(
    environmentId &&
    environments.some((environment) => environment.id === environmentId),
  );
}

export function isCompatibleRecipeEnvironment(
  environment: {
    isVerified?: boolean;
    config?: EnvironmentConfig;
  },
  request: { packages: string[] },
  adapter?: EnvironmentRecipeControlAdapter,
): boolean {
  const recipe = environment.config?.environment_recipe;
  if (!recipe) {
    return false;
  }
  const resolvedAdapter = adapter ?? getRecipeControlAdapter(recipe.type);
  if (!resolvedAdapter) {
    return false;
  }
  return resolvedAdapter.isCompatible(
    {
      isVerified: environment.isVerified,
      config: { environment_recipe: recipe },
    },
    request,
  );
}

export function isRecipeEnvironmentBlockedFromLaunch(
  environment: RoutableEnvironment,
): boolean {
  const recipe = environment.config?.environment_recipe;
  if (!recipe) {
    return false;
  }
  return !recipe.resolution || !environment.isVerified;
}
