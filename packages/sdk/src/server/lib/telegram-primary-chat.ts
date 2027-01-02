import { resolveEffectiveDeploymentEnvVars } from '@roomote/db/server';

export const TELEGRAM_PRIMARY_CHAT_ENV_VAR_NAME = 'TELEGRAM_PRIMARY_CHAT_ID';

export async function findTelegramPrimaryChatId(): Promise<string | null> {
  const deploymentEnvVars = await resolveEffectiveDeploymentEnvVars();
  const chatId =
    process.env[TELEGRAM_PRIMARY_CHAT_ENV_VAR_NAME]?.trim() ||
    deploymentEnvVars[TELEGRAM_PRIMARY_CHAT_ENV_VAR_NAME]?.trim() ||
    '';

  return chatId || null;
}
