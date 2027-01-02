import type {
  OAuthTokens,
  OAuthClientInformation,
  OAuthClientMetadata,
  OAuthProtectedResourceMetadata,
  OAuthServerMetadata,
  OAuthTokenEndpointAuthMethod,
} from '@roomote/types';

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const OAUTH_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_TOKEN_ENDPOINT_AUTH_METHOD = 'client_secret_post';

export class OAuthTokenRequestError extends Error {
  readonly oauthErrorCode: string | null;

  constructor(message: string, oauthErrorCode: string | null) {
    super(message);
    this.name = 'OAuthTokenRequestError';
    this.oauthErrorCode = oauthErrorCode;
  }
}

function parseOAuthErrorCode(bodyText: string): string | null {
  try {
    const body: unknown = JSON.parse(bodyText);

    if (
      body &&
      typeof body === 'object' &&
      typeof (body as { error?: unknown }).error === 'string'
    ) {
      return (body as { error: string }).error;
    }
  } catch {
    // Non-JSON error body (HTML error page, plain text): no code.
  }

  return null;
}

export interface OAuthRequestOptions {
  fetchImpl?: (
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    },
  ) => Promise<Response>;
  signal?: AbortSignal;
  resource?: string;
  tokenRequestFormat?: 'form' | 'json';
  usePkce?: boolean;
}

function serializeTokenRequest(
  body: URLSearchParams,
  options?: OAuthRequestOptions,
): { body: string; contentType: string } {
  if (options?.tokenRequestFormat === 'json') {
    return {
      body: JSON.stringify(Object.fromEntries(body)),
      contentType: 'application/json',
    };
  }
  return {
    body: body.toString(),
    contentType: 'application/x-www-form-urlencoded',
  };
}

function resolveFetch(options?: OAuthRequestOptions) {
  return (
    options?.fetchImpl ??
    ((url: string, init?: RequestInit) =>
      init === undefined ? fetch(url) : fetch(url, init))
  );
}

function oauthRequestSignal(options?: OAuthRequestOptions): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS);
  return options?.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
}

function fetchOAuthRequest(
  url: string,
  options?: OAuthRequestOptions,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<Response> {
  return resolveFetch(options)(url, {
    ...init,
    signal: oauthRequestSignal(options),
  });
}

function buildDirectAuthorizationServerMetadataUrl(
  mcpServerUrl: string,
): string {
  return new URL(
    '/.well-known/oauth-authorization-server',
    mcpServerUrl,
  ).toString();
}

function buildAuthorizationServerMetadataUrlFromIssuer(
  issuerUrl: string,
): string {
  const url = new URL(issuerUrl);
  const issuerPath =
    url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');

  url.pathname = `/.well-known/oauth-authorization-server${issuerPath}`;
  url.search = '';
  url.hash = '';

  return url.toString();
}

function buildProtectedResourceMetadataUrl(mcpServerUrl: string): string {
  const url = new URL(mcpServerUrl);
  const resourcePath =
    url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');

  url.pathname = `/.well-known/oauth-protected-resource${resourcePath}`;
  url.hash = '';

  return url.toString();
}

function getResourceMetadataUrlFromWwwAuthenticate(
  wwwAuthenticate: string | null,
): string | null {
  if (!wwwAuthenticate) {
    return null;
  }

  const match = wwwAuthenticate.match(
    /\bresource_metadata=(?:"([^"]+)"|([^,\s]+))/i,
  );

  return match?.[1] ?? match?.[2] ?? null;
}

function getFetchErrorMessage(
  metadataType: string,
  metadataUrl: string,
  response: Response,
): string {
  const statusText = response.statusText ? ` ${response.statusText}` : '';
  return `${metadataType} at ${metadataUrl} returned ${response.status}${statusText}`;
}

async function fetchOAuthServerMetadata(
  metadataUrl: string,
  options?: OAuthRequestOptions,
): Promise<OAuthServerMetadata> {
  const response = await fetchOAuthRequest(metadataUrl, options);

  if (!response.ok) {
    throw new Error(
      getFetchErrorMessage('OAuth server metadata', metadataUrl, response),
    );
  }

  const metadata: OAuthServerMetadata = await response.json();

  if (!metadata.authorization_endpoint || !metadata.token_endpoint) {
    throw new Error(
      `Invalid OAuth server metadata from ${metadataUrl}: missing required endpoints`,
    );
  }

  return metadata;
}

async function fetchProtectedResourceMetadata(
  metadataUrl: string,
  options?: OAuthRequestOptions,
): Promise<OAuthProtectedResourceMetadata> {
  const response = await fetchOAuthRequest(metadataUrl, options);

  if (!response.ok) {
    throw new Error(
      getFetchErrorMessage(
        'OAuth protected resource metadata',
        metadataUrl,
        response,
      ),
    );
  }

  return (await response.json()) as OAuthProtectedResourceMetadata;
}

async function fetchAdvertisedProtectedResourceMetadata(
  mcpServerUrl: string,
  options?: OAuthRequestOptions,
): Promise<OAuthProtectedResourceMetadata> {
  const response = await fetchOAuthRequest(mcpServerUrl, options);
  const metadataUrl = getResourceMetadataUrlFromWwwAuthenticate(
    response.headers.get('www-authenticate'),
  );

  if (!metadataUrl) {
    const statusText = response.statusText ? ` ${response.statusText}` : '';
    throw new Error(
      `MCP resource at ${mcpServerUrl} did not advertise resource_metadata (status ${response.status}${statusText})`,
    );
  }

  return fetchProtectedResourceMetadata(metadataUrl, options);
}

function formatDiscoveryError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function discoverOAuthProtectedResourceMetadata(
  mcpServerUrl: string,
  options?: OAuthRequestOptions,
): Promise<OAuthProtectedResourceMetadata | undefined> {
  try {
    return await fetchProtectedResourceMetadata(
      buildProtectedResourceMetadataUrl(mcpServerUrl),
      options,
    );
  } catch {
    // Fall through to the advertised metadata hint.
  }

  try {
    return await fetchAdvertisedProtectedResourceMetadata(
      mcpServerUrl,
      options,
    );
  } catch {
    return undefined;
  }
}

export async function discoverOAuthEndpoints(
  mcpServerUrl: string,
  options?: OAuthRequestOptions,
): Promise<OAuthServerMetadata> {
  const errors: string[] = [];

  try {
    return await fetchOAuthServerMetadata(
      buildDirectAuthorizationServerMetadataUrl(mcpServerUrl),
      options,
    );
  } catch (error) {
    errors.push(formatDiscoveryError(error));
  }

  try {
    const protectedResourceMetadata =
      await discoverOAuthProtectedResourceMetadata(mcpServerUrl, options);

    if (!protectedResourceMetadata?.authorization_servers?.length) {
      throw new Error(
        `Invalid OAuth protected resource metadata for ${mcpServerUrl}: missing authorization_servers`,
      );
    }

    for (const issuerUrl of protectedResourceMetadata.authorization_servers ??
      []) {
      try {
        return await fetchOAuthServerMetadata(
          buildAuthorizationServerMetadataUrlFromIssuer(issuerUrl),
          options,
        );
      } catch (error) {
        errors.push(formatDiscoveryError(error));
      }
    }
  } catch (error) {
    errors.push(formatDiscoveryError(error));
  }

  throw new Error(`Failed to discover OAuth endpoints: ${errors.join('; ')}`);
}

export class ClientRegistrationRejectedError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(`OAuth client registration failed: ${body}`);
    this.name = 'ClientRegistrationRejectedError';
    this.status = status;
    this.body = body;
  }

  get isRefusal(): boolean {
    return (
      this.status >= 400 &&
      this.status < 500 &&
      this.status !== 408 &&
      this.status !== 429
    );
  }
}

export async function registerOAuthClient(
  registrationEndpoint: string,
  metadata: OAuthClientMetadata,
  options?: OAuthRequestOptions,
): Promise<OAuthClientInformation> {
  const response = await fetchOAuthRequest(registrationEndpoint, options, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(metadata),
  });

  if (!response.ok) {
    throw new ClientRegistrationRejectedError(
      response.status,
      await response.text(),
    );
  }

  const clientInfo: OAuthClientInformation = await response.json();

  if (!clientInfo.client_id) {
    throw new Error('Invalid client registration response: missing client_id');
  }

  return clientInfo;
}

export function getPreferredTokenEndpointAuthMethod(
  serverMetadata: OAuthServerMetadata,
): OAuthTokenEndpointAuthMethod {
  const supportedMethods = serverMetadata.token_endpoint_auth_methods_supported;

  if (!supportedMethods?.length) {
    return DEFAULT_TOKEN_ENDPOINT_AUTH_METHOD;
  }

  if (supportedMethods.includes('client_secret_post')) {
    return 'client_secret_post';
  }

  if (supportedMethods.includes('client_secret_basic')) {
    return 'client_secret_basic';
  }

  if (supportedMethods.includes('none')) {
    return 'none';
  }

  return DEFAULT_TOKEN_ENDPOINT_AUTH_METHOD;
}

export function generateCodeVerifier(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return base64UrlEncode(array);
}

export async function generateCodeChallenge(
  codeVerifier: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

export function generateState(): string {
  return crypto.randomUUID();
}

function base64UrlEncode(buffer: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...buffer));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

export function tokenNeedsRefresh(expiresAt: Date | null): boolean {
  if (!expiresAt) {
    return false;
  }

  const now = Date.now();
  const expiresAtMs = expiresAt.getTime();

  return now >= expiresAtMs - TOKEN_REFRESH_BUFFER_MS;
}

function resolveTokenEndpointAuthMethod(
  clientInfo: OAuthClientInformation,
): OAuthTokenEndpointAuthMethod {
  if (clientInfo.token_endpoint_auth_method) {
    return clientInfo.token_endpoint_auth_method;
  }

  return clientInfo.client_secret ? 'client_secret_post' : 'none';
}

function applyTokenEndpointClientAuthentication(
  body: URLSearchParams,
  headers: Record<string, string>,
  clientInfo: OAuthClientInformation,
) {
  const tokenEndpointAuthMethod = resolveTokenEndpointAuthMethod(clientInfo);

  switch (tokenEndpointAuthMethod) {
    case 'none':
      body.append('client_id', clientInfo.client_id);
      return;
    case 'client_secret_basic': {
      if (!clientInfo.client_secret) {
        throw new Error(
          'client_secret_basic requires a registered client_secret',
        );
      }

      const credentials = Buffer.from(
        `${clientInfo.client_id}:${clientInfo.client_secret}`,
      ).toString('base64');

      headers.Authorization = `Basic ${credentials}`;
      return;
    }
    case 'client_secret_post':
    default:
      body.append('client_id', clientInfo.client_id);

      if (!clientInfo.client_secret) {
        throw new Error(
          'client_secret_post requires a registered client_secret',
        );
      }

      body.append('client_secret', clientInfo.client_secret);
  }
}

export async function exchangeCodeForTokens(
  tokenEndpoint: string,
  code: string,
  codeVerifier: string,
  clientInfo: OAuthClientInformation,
  redirectUri: string,
  options?: OAuthRequestOptions,
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  if (options?.usePkce !== false) {
    body.append('code_verifier', codeVerifier);
  }

  if (options?.resource) {
    body.append('resource', options.resource);
  }

  const headers: Record<string, string> = {};
  applyTokenEndpointClientAuthentication(body, headers, clientInfo);
  const serialized = serializeTokenRequest(body, options);
  headers['Content-Type'] = serialized.contentType;

  const response = await fetchOAuthRequest(tokenEndpoint, options, {
    method: 'POST',
    headers,
    body: serialized.body,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new OAuthTokenRequestError(
      `Token exchange failed: ${errorText}`,
      parseOAuthErrorCode(errorText),
    );
  }

  const tokens: OAuthTokens = await response.json();

  if (!tokens.access_token) {
    throw new Error('Invalid token response: missing access_token');
  }

  return tokens;
}

export async function refreshOAuthToken(
  tokenEndpoint: string,
  clientInfo: OAuthClientInformation,
  refreshToken: string,
  options?: OAuthRequestOptions,
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  if (options?.resource) {
    body.append('resource', options.resource);
  }

  const headers: Record<string, string> = {};
  applyTokenEndpointClientAuthentication(body, headers, clientInfo);
  const serialized = serializeTokenRequest(body, options);
  headers['Content-Type'] = serialized.contentType;

  const response = await fetchOAuthRequest(tokenEndpoint, options, {
    method: 'POST',
    headers,
    body: serialized.body,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new OAuthTokenRequestError(
      `Token refresh failed: ${errorText}`,
      parseOAuthErrorCode(errorText),
    );
  }

  const tokens: OAuthTokens = await response.json();

  if (!tokens.access_token) {
    throw new Error('Invalid refresh response: missing access_token');
  }

  return tokens;
}
