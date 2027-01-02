import { TelegramCommunicationProvider } from '@roomote/communication/telegram-provider';
import { resolveTelegramRuntimeCredentials } from '@roomote/db/server';

type TelegramCommunicationProviderRuntimeOptions = {
  fetch?: typeof fetch;
};

export async function createTelegramCommunicationProviderFromRuntimeCredentials(
  options?: TelegramCommunicationProviderRuntimeOptions,
): Promise<TelegramCommunicationProvider | null> {
  const { botToken } = await resolveTelegramRuntimeCredentials();

  if (!botToken) {
    return null;
  }

  return new TelegramCommunicationProvider({
    botToken,
    ...(options?.fetch ? { fetch: options.fetch } : {}),
  });
}
