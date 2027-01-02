import { DiscordCommunicationProvider } from '@roomote/communication/discord-provider';
import { resolveDiscordRuntimeCredentials } from '@roomote/db/server';

type DiscordCommunicationProviderRuntimeOptions = {
  fetch?: typeof fetch;
};

export async function createDiscordCommunicationProviderFromRuntimeCredentials(
  options?: DiscordCommunicationProviderRuntimeOptions,
): Promise<DiscordCommunicationProvider | null> {
  const { botToken, applicationId } = await resolveDiscordRuntimeCredentials();

  if (!botToken) {
    return null;
  }

  return new DiscordCommunicationProvider({
    botToken,
    ...(applicationId ? { applicationId } : {}),
    ...(options?.fetch ? { fetch: options.fetch } : {}),
  });
}
