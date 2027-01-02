const DEPLOYMENT_APP_NAME_MAX_LENGTH = 34;
const DEPLOYMENT_APP_NAME_PREFIX = 'roomote-';

export const DEPLOYMENT_APP_DESCRIPTION = 'Cloud coding agents for all';

export function buildDeploymentAppName(publicOrigin: string): string {
  const host = new URL(publicOrigin).hostname
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!host) {
    return 'roomote';
  }

  const candidate = host.startsWith('roomote')
    ? host
    : `${DEPLOYMENT_APP_NAME_PREFIX}${host}`;

  return candidate.slice(0, DEPLOYMENT_APP_NAME_MAX_LENGTH).replace(/-+$/g, '');
}
