import { Env } from '@roomote/env';

const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';

export function getTelegramApiBaseUrl(): string {
  const configuredUrl = (
    process.env.TELEGRAM_API_BASE_URL ??
    Env.TELEGRAM_API_BASE_URL ??
    DEFAULT_TELEGRAM_API_BASE_URL
  ).trim();

  return configuredUrl.replace(/\/+$/, '');
}
