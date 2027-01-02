import { Job } from 'bullmq';

import { buildSuggestedTasksFollowupReminderText } from '@roomote/communication/chat-messages';
import {
  createTelegramCommunicationProviderFromRuntimeCredentials,
  telegramSuggestedTasksOnboardingFollowupRequestSchema,
} from '@roomote/sdk/server';

import {
  buildSuggestedTasksSettingsUrl,
  runSuggestedTasksOnboardingFollowupJob,
} from './suggested-tasks-onboarding-followup';

export const telegramSuggestedTasksOnboardingFollowupJob = async (
  job: Job,
): Promise<void> => {
  await runSuggestedTasksOnboardingFollowupJob({
    job,
    label: 'TelegramSuggestedTasksOnboardingFollowup',
    requestSchema: telegramSuggestedTasksOnboardingFollowupRequestSchema,
    send: async (data) => {
      const provider =
        await createTelegramCommunicationProviderFromRuntimeCredentials();

      if (!provider) {
        console.warn(
          '[TelegramSuggestedTasksOnboardingFollowup] Telegram bot token is not configured, skipping',
        );
        return;
      }

      await provider.postMessage({
        channelId: data.chatId,
        ...(data.threadId ? { threadId: data.threadId } : {}),
        replyToMessageId: data.introMessageId,
        text: buildSuggestedTasksFollowupReminderText(),
        textFormat: 'markdown',
        buttons: [
          [
            {
              text: 'Open Automations',
              url: buildSuggestedTasksSettingsUrl({
                source: 'telegram',
                campaign: 'telegram.suggested_tasks_followup',
              }),
            },
          ],
        ],
      });

      console.log(
        `[TelegramSuggestedTasksOnboardingFollowup] Posted follow-up to chat ${data.chatId} for sourceTaskId=${data.sourceTaskId}`,
      );
    },
  });
};
