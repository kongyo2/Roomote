import { Job } from 'bullmq';

import { buildSuggestedTasksFollowupReminderText } from '@roomote/communication/chat-messages';
import {
  createTeamsCommunicationProviderFromRuntimeCredentials,
  teamsSuggestedTasksOnboardingFollowupRequestSchema,
} from '@roomote/sdk/server';

import {
  buildSuggestedTasksSettingsUrl,
  runSuggestedTasksOnboardingFollowupJob,
} from './suggested-tasks-onboarding-followup';

export const teamsSuggestedTasksOnboardingFollowupJob = async (
  job: Job,
): Promise<void> => {
  await runSuggestedTasksOnboardingFollowupJob({
    job,
    label: 'TeamsSuggestedTasksOnboardingFollowup',
    requestSchema: teamsSuggestedTasksOnboardingFollowupRequestSchema,
    send: async (data) => {
      const provider =
        await createTeamsCommunicationProviderFromRuntimeCredentials();

      if (!provider) {
        console.warn(
          '[TeamsSuggestedTasksOnboardingFollowup] Teams bot credentials are not configured, skipping',
        );
        return;
      }

      const settingsUrl = buildSuggestedTasksSettingsUrl({
        source: 'teams',
        campaign: 'teams.suggested_tasks_followup',
      });

      await provider.postMessage({
        channelId: data.conversationId,
        serviceUrl: data.serviceUrl,
        replyToMessageId: data.introMessageId,
        threadId: data.introMessageId,
        text: buildSuggestedTasksFollowupReminderText({
          automationsLabel: `[Automations](${settingsUrl})`,
        }),
        textFormat: 'markdown',
      });

      console.log(
        `[TeamsSuggestedTasksOnboardingFollowup] Posted follow-up to conversation ${data.conversationId} for sourceTaskId=${data.sourceTaskId}`,
      );
    },
  });
};
