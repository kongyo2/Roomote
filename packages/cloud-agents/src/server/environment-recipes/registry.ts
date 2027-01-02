import type { EnvironmentRecipe } from '@roomote/types';

import type { EnvironmentRecipeControlAdapter } from './common';
import { rBioconductorControlAdapter } from './r-bioconductor-adapter';

const CONTROL_ADAPTERS: EnvironmentRecipeControlAdapter[] = [
  rBioconductorControlAdapter,
];

export function getRecipeControlAdapter(
  type: EnvironmentRecipe['type'],
): EnvironmentRecipeControlAdapter | undefined {
  return CONTROL_ADAPTERS.find((adapter) => adapter.type === type);
}

export function requireRecipeControlAdapter(
  type: EnvironmentRecipe['type'],
): EnvironmentRecipeControlAdapter {
  const adapter = getRecipeControlAdapter(type);
  if (!adapter) {
    throw new Error(
      `No control-plane adapter registered for recipe type ${type}`,
    );
  }
  return adapter;
}

export function listRecipeControlAdapterTypes(): EnvironmentRecipe['type'][] {
  return CONTROL_ADAPTERS.map((adapter) => adapter.type);
}
