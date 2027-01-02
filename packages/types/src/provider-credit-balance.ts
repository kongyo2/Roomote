export type ProviderCreditBalanceProviderId = 'openrouter' | 'roomote';

export interface ProviderCreditBalance {
  providerId: ProviderCreditBalanceProviderId;
  remaining?: number;
  limit?: number;
  usage?: number;
  currency?: string;
  unlimited?: boolean;
  fetchedAt: string;
}

export const OPENROUTER_KEY_ENDPOINT =
  'https://openrouter.ai/api/v1/key' as const;
