export type DeploymentAccessPolicy = {
  slackTeamId: string | null;
};

export function normalizeDeploymentAccessPolicy(
  value: unknown,
): DeploymentAccessPolicy | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const candidate = value as Partial<DeploymentAccessPolicy>;

  return {
    slackTeamId:
      typeof candidate.slackTeamId === 'string' && candidate.slackTeamId.trim()
        ? candidate.slackTeamId.trim()
        : null,
  };
}
