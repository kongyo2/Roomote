import type {
  BackgroundAutomationKey,
  BackgroundAutomationTargetKind,
} from './background-agents';

export type AutomationDestinationAutomationId =
  | 'managerStats'
  | 'providerUsageLimit'
  | 'sentryTriage'
  | 'dependabotTriage'
  | 'codeqlTriage'
  | 'securityAuditor'
  | 'codeQualityAuditor'
  | 'ciFailureTriage'
  | 'suggester'
  | 'announcer'
  | 'platformIssueAlerts';

export type AutomationDestinationDescriptor = {
  automationId: AutomationDestinationAutomationId;
  automationKey: BackgroundAutomationKey;
  slackField: `${string}SlackChannel`;
  discordField: `${string}DiscordChannel`;
  emailField: `${string}EmailIdentityId`;
  slackSettingsKey: `${string}SlackChannelId`;
  discordSettingsKey: `${string}DiscordChannelId`;
  emailSettingsKey: `${string}EmailIdentityId`;
  emailUserSettingsKey: `${string}EmailUserId`;
  slackSettingsIncludesManagerFallback: boolean;
  optionalDiscordInput: boolean;
  managedTargetKinds: readonly BackgroundAutomationTargetKind[];
};

export const AUTOMATION_DESTINATION_DESCRIPTORS = [
  {
    automationId: 'managerStats',
    automationKey: 'manager_stats',
    slackField: 'managerStatsSlackChannel',
    discordField: 'managerStatsDiscordChannel',
    emailField: 'managerStatsEmailIdentityId',
    slackSettingsKey: 'managerStatsSlackChannelId',
    discordSettingsKey: 'managerStatsDiscordChannelId',
    emailSettingsKey: 'managerStatsEmailIdentityId',
    emailUserSettingsKey: 'managerStatsEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'providerUsageLimit',
    automationKey: 'provider_usage_limit',
    slackField: 'providerUsageLimitSlackChannel',
    discordField: 'providerUsageLimitDiscordChannel',
    emailField: 'providerUsageLimitEmailIdentityId',
    slackSettingsKey: 'providerUsageLimitSlackChannelId',
    discordSettingsKey: 'providerUsageLimitDiscordChannelId',
    emailSettingsKey: 'providerUsageLimitEmailIdentityId',
    emailUserSettingsKey: 'providerUsageLimitEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: true,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'sentryTriage',
    automationKey: 'sentry_triage',
    slackField: 'sentryTriageSlackChannel',
    discordField: 'sentryTriageDiscordChannel',
    emailField: 'sentryTriageEmailIdentityId',
    slackSettingsKey: 'sentryTriageSlackChannelId',
    discordSettingsKey: 'sentryTriageDiscordChannelId',
    emailSettingsKey: 'sentryTriageEmailIdentityId',
    emailUserSettingsKey: 'sentryTriageEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: [
      'slack_channel',
      'discord_channel',
      'email_user',
      'sentry_project',
    ],
  },
  {
    automationId: 'dependabotTriage',
    automationKey: 'dependabot_triage',
    slackField: 'dependabotTriageSlackChannel',
    discordField: 'dependabotTriageDiscordChannel',
    emailField: 'dependabotTriageEmailIdentityId',
    slackSettingsKey: 'dependabotTriageSlackChannelId',
    discordSettingsKey: 'dependabotTriageDiscordChannelId',
    emailSettingsKey: 'dependabotTriageEmailIdentityId',
    emailUserSettingsKey: 'dependabotTriageEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'codeqlTriage',
    automationKey: 'codeql_triage',
    slackField: 'codeqlTriageSlackChannel',
    discordField: 'codeqlTriageDiscordChannel',
    emailField: 'codeqlTriageEmailIdentityId',
    slackSettingsKey: 'codeqlTriageSlackChannelId',
    discordSettingsKey: 'codeqlTriageDiscordChannelId',
    emailSettingsKey: 'codeqlTriageEmailIdentityId',
    emailUserSettingsKey: 'codeqlTriageEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'securityAuditor',
    automationKey: 'security_auditor',
    slackField: 'securityAuditorSlackChannel',
    discordField: 'securityAuditorDiscordChannel',
    emailField: 'securityAuditorEmailIdentityId',
    slackSettingsKey: 'securityAuditorSlackChannelId',
    discordSettingsKey: 'securityAuditorDiscordChannelId',
    emailSettingsKey: 'securityAuditorEmailIdentityId',
    emailUserSettingsKey: 'securityAuditorEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'codeQualityAuditor',
    automationKey: 'code_quality_auditor',
    slackField: 'codeQualityAuditorSlackChannel',
    discordField: 'codeQualityAuditorDiscordChannel',
    emailField: 'codeQualityAuditorEmailIdentityId',
    slackSettingsKey: 'codeQualityAuditorSlackChannelId',
    discordSettingsKey: 'codeQualityAuditorDiscordChannelId',
    emailSettingsKey: 'codeQualityAuditorEmailIdentityId',
    emailUserSettingsKey: 'codeQualityAuditorEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'ciFailureTriage',
    automationKey: 'ci_failure_triage',
    slackField: 'ciFailureTriageSlackChannel',
    discordField: 'ciFailureTriageDiscordChannel',
    emailField: 'ciFailureTriageEmailIdentityId',
    slackSettingsKey: 'ciFailureTriageSlackChannelId',
    discordSettingsKey: 'ciFailureTriageDiscordChannelId',
    emailSettingsKey: 'ciFailureTriageEmailIdentityId',
    emailUserSettingsKey: 'ciFailureTriageEmailUserId',
    slackSettingsIncludesManagerFallback: true,
    optionalDiscordInput: false,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'suggester',
    automationKey: 'suggester',
    slackField: 'suggesterSlackChannel',
    discordField: 'suggesterDiscordChannel',
    emailField: 'suggesterEmailIdentityId',
    slackSettingsKey: 'suggesterSlackChannelId',
    discordSettingsKey: 'suggesterDiscordChannelId',
    emailSettingsKey: 'suggesterEmailIdentityId',
    emailUserSettingsKey: 'suggesterEmailUserId',
    slackSettingsIncludesManagerFallback: false,
    optionalDiscordInput: true,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'announcer',
    automationKey: 'announcer',
    slackField: 'announcerSlackChannel',
    discordField: 'announcerDiscordChannel',
    emailField: 'announcerEmailIdentityId',
    slackSettingsKey: 'announcerSlackChannelId',
    discordSettingsKey: 'announcerDiscordChannelId',
    emailSettingsKey: 'announcerEmailIdentityId',
    emailUserSettingsKey: 'announcerEmailUserId',
    slackSettingsIncludesManagerFallback: false,
    optionalDiscordInput: true,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
  {
    automationId: 'platformIssueAlerts',
    automationKey: 'platform_issue_alerts',
    slackField: 'platformIssueSlackChannel',
    discordField: 'platformIssueDiscordChannel',
    emailField: 'platformIssueEmailIdentityId',
    slackSettingsKey: 'platformIssueSlackChannelId',
    discordSettingsKey: 'platformIssueDiscordChannelId',
    emailSettingsKey: 'platformIssueEmailIdentityId',
    emailUserSettingsKey: 'platformIssueEmailUserId',
    slackSettingsIncludesManagerFallback: false,
    optionalDiscordInput: true,
    managedTargetKinds: ['slack_channel', 'discord_channel', 'email_user'],
  },
] as const satisfies readonly AutomationDestinationDescriptor[];

export type AutomationDestinationDescriptorItem =
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number];

export type AutomationDestinationSlackField =
  AutomationDestinationDescriptorItem['slackField'];

export type AutomationDestinationDiscordField =
  AutomationDestinationDescriptorItem['discordField'];

export type AutomationDestinationEmailField =
  AutomationDestinationDescriptorItem['emailField'];

export type AutomationDestinationSlackSettingsKey =
  AutomationDestinationDescriptorItem['slackSettingsKey'];

export type AutomationDestinationDiscordSettingsKey =
  AutomationDestinationDescriptorItem['discordSettingsKey'];

export type AutomationDestinationEmailSettingsKey =
  AutomationDestinationDescriptorItem['emailSettingsKey'];

export type AutomationDestinationEmailUserSettingsKey =
  AutomationDestinationDescriptorItem['emailUserSettingsKey'];

const AUTOMATION_DESTINATION_BY_ID = new Map<
  string,
  AutomationDestinationDescriptorItem
>(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.automationId,
    descriptor,
  ]),
);

const AUTOMATION_DESTINATION_BY_KEY = new Map<
  string,
  AutomationDestinationDescriptorItem
>(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.automationKey,
    descriptor,
  ]),
);

const AUTOMATION_DESTINATION_BY_SLACK_FIELD = new Map<
  string,
  AutomationDestinationDescriptorItem
>(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.slackField,
    descriptor,
  ]),
);

export function getAutomationDestinationDescriptorById(
  automationId: string,
): AutomationDestinationDescriptorItem | null {
  return AUTOMATION_DESTINATION_BY_ID.get(automationId) ?? null;
}

export function getAutomationDestinationDescriptorByKey(
  automationKey: BackgroundAutomationKey,
): AutomationDestinationDescriptorItem | null {
  return AUTOMATION_DESTINATION_BY_KEY.get(automationKey) ?? null;
}

export function getAutomationDestinationDescriptorBySlackField(
  slackField: string,
): AutomationDestinationDescriptorItem | null {
  return AUTOMATION_DESTINATION_BY_SLACK_FIELD.get(slackField) ?? null;
}

export function isAutomationDestinationAutomationId(
  value: string,
): value is AutomationDestinationAutomationId {
  return AUTOMATION_DESTINATION_BY_ID.has(value);
}
