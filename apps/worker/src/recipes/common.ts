import { createHash } from 'node:crypto';

import type { Command, EnvironmentRecipe } from '@roomote/types';

export interface EnvironmentRecipeWorkerAdapter {
  type: EnvironmentRecipe['type'];
  setupPlanName: string;
  buildResolutionCommands(input: {
    recipe: EnvironmentRecipe;
    recipePath: string;
  }): readonly Command[];
  buildRestoreCommands(input: {
    recipe: EnvironmentRecipe;
    recipePath: string;
  }): readonly Command[];
  readResolvedRecipe(input: {
    recipe: EnvironmentRecipe;
    recipePath: string;
  }): Promise<EnvironmentRecipe | null>;
  materializeResolution?(input: {
    recipe: EnvironmentRecipe;
    recipePath: string;
  }): Promise<void>;
  afterRestore?(input: {
    recipe: EnvironmentRecipe;
    recipePath: string;
    workspacePath: string;
  }): Promise<void>;
}

function stableJsonStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJsonStringify).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([key, entryValue]) =>
          `${JSON.stringify(key)}:${stableJsonStringify(entryValue)}`,
      );
    return `{${entries.join(',')}}`;
  }

  return JSON.stringify(value);
}

function stableRecipeJsonSha256(value: unknown): string {
  return createHash('sha256').update(stableJsonStringify(value)).digest('hex');
}

export function computeResolutionFingerprint(
  resolution: Omit<
    NonNullable<EnvironmentRecipe['resolution']>,
    'resolution_fingerprint'
  >,
): string {
  return stableRecipeJsonSha256(resolution);
}
