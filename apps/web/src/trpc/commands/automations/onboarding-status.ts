import { getBackgroundAgentSettingsForDeployment } from '@roomote/db/server';
import { hasEnabledBackgroundAgents } from '@roomote/types';

import type { UserAuthSuccess } from '@/types';

import { assertAdmin } from './feature-gates';

export type AutomationOnboardingStatus = {
  hasEnabledAutomations: boolean;
};

export async function getAutomationOnboardingStatusCommand(
  auth: UserAuthSuccess,
): Promise<AutomationOnboardingStatus> {
  assertAdmin(auth);

  const settings = await getBackgroundAgentSettingsForDeployment();
  const {
    providerUsageLimitFrequency: _providerUsageLimitFrequency,
    ...userConfiguredAutomationSettings
  } = settings;

  return {
    hasEnabledAutomations: hasEnabledBackgroundAgents(
      userConfiguredAutomationSettings,
    ),
  };
}
