import { db, environmentVariables } from '@roomote/db/server';
import { TELEGRAM_PRIMARY_CHAT_ENV_VAR_NAME } from '@roomote/sdk/server/telegram-primary-chat';

import { apiLogger } from '../../logging.js';

export { findTelegramPrimaryChatId } from '@roomote/sdk/server/telegram-primary-chat';

export async function captureTelegramPrimaryChatBestEffort(input: {
  chatId: string;
  launchOwnerUserId: string;
}): Promise<void> {
  try {
    await db
      .insert(environmentVariables)
      .values({
        name: TELEGRAM_PRIMARY_CHAT_ENV_VAR_NAME,
        value: input.chatId,
        createdByUserId: input.launchOwnerUserId,
        lastUpdatedByUserId: input.launchOwnerUserId,
      })
      .onConflictDoNothing({ target: environmentVariables.name });
  } catch (error) {
    apiLogger.warn(
      `[telegram] Failed to capture Telegram primary chat: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
