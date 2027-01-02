const DEFAULT_AGENTMAIL_API_BASE_URL = 'https://api.agentmail.to';

export function getAgentMailApiBaseUrl(): string {
  const configuredUrl = (
    process.env.AGENTMAIL_API_BASE_URL ?? DEFAULT_AGENTMAIL_API_BASE_URL
  ).trim();

  return configuredUrl.replace(/\/+$/, '');
}
