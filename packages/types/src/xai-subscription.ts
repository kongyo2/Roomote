export const DEFAULT_XAI_OAUTH_CLIENT_ID =
  'b1a00492-073a-47ea-816f-4c329264a828';
export const XAI_OAUTH_CLIENT_ID_ENV_VAR_NAME = 'XAI_OAUTH_CLIENT_ID';

export const XAI_OAUTH_ISSUER = 'https://auth.x.ai';
export const XAI_OAUTH_DEVICE_CODE_ENDPOINT = `${XAI_OAUTH_ISSUER}/oauth2/device/code`;
export const XAI_OAUTH_TOKEN_ENDPOINT = `${XAI_OAUTH_ISSUER}/oauth2/token`;
export const XAI_OAUTH_DEVICE_VERIFICATION_URL = 'https://accounts.x.ai';

export const XAI_OAUTH_SCOPE =
  'openid profile email offline_access grok-cli:access api:access';

export const XAI_OPENCODE_PROVIDER_ID = 'xai';

export const XAI_REFRESH_SAFETY_MARGIN_MS = 60 * 60 * 1000;

export const XAI_DEFAULT_ACCESS_TOKEN_TTL_MS = 6 * 3600 * 1000;

export const XAI_POLL_SLOW_DOWN_MS = 5_000;
