import { ALL_REPOSITORIES, FAST_EXECUTION } from '@roomote/types';

export type SuggestedTaskLaunchTarget =
  | { kind: 'router' }
  | { kind: 'fast' }
  | { kind: 'all_repositories' }
  | { kind: 'environment'; environmentId: string }
  | { kind: 'legacy_pinned' };

export function resolveSuggestedTaskLaunchTarget(input: {
  launchTarget?: string | null;
  usesRouterLaunch?: boolean;
  targetEnvironmentId?: string | null;
  targetRepositoryFullName?: string | null;
}): SuggestedTaskLaunchTarget {
  const explicitTarget = input.launchTarget || null;
  const sentinelSource = explicitTarget ?? input.targetRepositoryFullName;
  if (sentinelSource === FAST_EXECUTION) {
    return { kind: 'fast' };
  }
  if (sentinelSource === ALL_REPOSITORIES) {
    return { kind: 'all_repositories' };
  }
  if (explicitTarget) {
    return { kind: 'environment', environmentId: explicitTarget };
  }
  if (!input.targetRepositoryFullName && input.targetEnvironmentId) {
    return {
      kind: 'environment',
      environmentId: input.targetEnvironmentId,
    };
  }
  return input.usesRouterLaunch
    ? { kind: 'router' }
    : { kind: 'legacy_pinned' };
}

export function resolveSuggestedTaskPinnedEnvironmentId(
  target: SuggestedTaskLaunchTarget,
  suggestion: { targetEnvironmentId?: string | null },
): string | null {
  if (target.kind === 'environment') {
    return target.environmentId;
  }
  if (target.kind === 'legacy_pinned') {
    return suggestion.targetEnvironmentId || null;
  }
  return null;
}
