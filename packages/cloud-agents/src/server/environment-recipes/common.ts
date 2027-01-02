import { createHash } from 'node:crypto';

import type { EnvironmentConfig, EnvironmentRecipe } from '@roomote/types';

export interface EnvironmentRecipeRequestDescriptor {
  setupTimeBoundMinutes: number;
  persistenceImpact: string;
  impactSummary: string;
}

export interface RecipeValidationFailure {
  valid: false;
  error: string;
}

export interface EnvironmentRecipeControlAdapter {
  type: EnvironmentRecipe['type'];
  schemaVersion: EnvironmentRecipe['schema_version'];
  normalizeRequest(request: { packages: string[] }): { packages: string[] };
  computeRequestFingerprint(request: { packages: string[] }): string;
  computeResolutionFingerprint(
    resolution: NonNullable<EnvironmentRecipe['resolution']>,
  ): string;
  describeSetupRequest(request: {
    packages: string[];
  }): EnvironmentRecipeRequestDescriptor;
  isCompatible(
    environment: {
      isVerified?: boolean;
      config: Pick<EnvironmentConfig, 'environment_recipe'>;
    },
    request: { packages: string[] },
  ): boolean;
  validateResolvedRecipe(
    recipe: EnvironmentRecipe,
  ): { valid: true } | RecipeValidationFailure;
  buildVerificationInstructions(recipe: EnvironmentRecipe): string;
  fallbackDisplayName: string;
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

export function stableRecipeJsonSha256(value: unknown): string {
  return createHash('sha256').update(stableJsonStringify(value)).digest('hex');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
