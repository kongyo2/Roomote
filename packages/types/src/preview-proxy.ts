export const DEFAULT_PREVIEW_PROXY_BASE_URL =
  'http://roomotepreview.localhost:18081';

const NON_USER_FACING_PORT_NAMES = new Set(['SANDBOX_SERVER', 'EDITOR', 'GUI']);

export const DEFAULT_AUTH_BYPASS_HEADER_NAME = 'x-bypass-roomote-auth';

export const PREVIEW_PROXY_BASE_URL_ENV_VAR = 'PREVIEW_PROXY_BASE_URL';

export const PREVIEW_DOMAIN_ENV_VAR = 'PREVIEW_DOMAINS';

export const HIDE_PREVIEW_WIDGET_COOKIE = 'roomote_hide_preview_widget';

export function getPreviewProxyBaseUrl(baseUrlRaw: string | undefined): string {
  if (!baseUrlRaw) {
    throw new Error(
      'PREVIEW_PROXY_BASE_URL environment variable is required but not configured',
    );
  }

  try {
    new URL(baseUrlRaw);
  } catch {
    throw new Error(`PREVIEW_PROXY_BASE_URL is not a valid URL: ${baseUrlRaw}`);
  }

  return baseUrlRaw;
}

export function buildPreviewProxyUrl(
  taskId: string,
  portName: string,
  baseUrl: string,
  subdomainSuffix?: string,
): string {
  const normalizedPortName = portName.toLowerCase();
  const subdomain = subdomainSuffix
    ? `${taskId}-${normalizedPortName}-${subdomainSuffix}`
    : `${taskId}-${normalizedPortName}`;

  const url = new URL(baseUrl);
  url.hostname = `${subdomain}.${url.hostname}`;

  return url.toString().replace(/\/$/, '');
}

export function getPreviewDomain(
  previewDomainsRaw: string | undefined,
): string {
  if (!previewDomainsRaw) {
    throw new Error(
      'PREVIEW_DOMAINS environment variable is required but not configured',
    );
  }

  const domains = previewDomainsRaw
    .split(',')
    .map((d) => d.trim().split(':')[0])
    .filter(Boolean);
  const domain = domains[0];

  if (!domain) {
    throw new Error('PREVIEW_DOMAINS environment variable is empty or invalid');
  }

  return domain;
}

export function getFirstNonInternalPortName(
  portNames: string[],
): string | null {
  return (
    portNames.find((name) => !NON_USER_FACING_PORT_NAMES.has(name)) ?? null
  );
}

export function getPrimaryPortName(
  machineDomain: string | null | undefined,
  machineDomains: Record<string, string> | null | undefined,
  primaryPortName?: string | null,
): string | null {
  if (
    primaryPortName &&
    machineDomains &&
    primaryPortName in machineDomains &&
    !NON_USER_FACING_PORT_NAMES.has(primaryPortName.toUpperCase())
  ) {
    return primaryPortName;
  }

  if (!machineDomains || typeof machineDomains !== 'object') {
    return null;
  }

  if (machineDomain) {
    const matchedPortName = Object.entries(machineDomains).find(
      ([, domain]) => domain === machineDomain,
    )?.[0];

    if (
      matchedPortName &&
      !NON_USER_FACING_PORT_NAMES.has(matchedPortName.toUpperCase())
    ) {
      return matchedPortName;
    }
  }

  return getFirstNonInternalPortName(Object.keys(machineDomains));
}

export function appendInitialPath(
  previewUrl: string,
  initialPath: string | undefined | null,
): string {
  if (!initialPath) {
    return previewUrl;
  }

  const url = new URL(previewUrl);
  const pathUrl = new URL(initialPath, 'http://dummy');

  url.pathname = pathUrl.pathname;
  url.search = pathUrl.search;
  url.hash = pathUrl.hash;

  return url.toString();
}

export function getPrimaryInitialPath(
  machineDomain: string | null | undefined,
  machineDomains: Record<string, string> | null | undefined,
  initialPaths: Record<string, string> | null | undefined,
  primaryPortName?: string | null,
): string | undefined {
  if (!machineDomains || !initialPaths) {
    return undefined;
  }

  const portName = getPrimaryPortName(
    machineDomain,
    machineDomains,
    primaryPortName,
  );

  return portName ? initialPaths[portName] : undefined;
}
