import type {
  AnnouncerFrequency,
  AutomationDestinationEmailField,
  AutomationDestinationProvider,
  BackgroundAutomationKey,
  ChannelAutoStartLaunchMode,
  CommunicationProvider,
  ConflictResolverMaxPrAgeDays,
  ConflictResolverFrequency,
  DependabotTriageFrequency,
  CodeqlTriageFrequency,
  ManagerStatsFrequency,
  ProviderUsageLimitFrequency,
  PrReviewSettings,
  ScheduleOnlyBackgroundAutomationFrequency,
  ScheduleOnlyBackgroundAutomationFrequencyField,
  ScheduleOnlyBackgroundAutomationId,
  SentryTriageFrequency,
  SuggesterFrequency,
} from '@roomote/types';

export type BackgroundAgentFieldErrorKey =
  | 'general'
  | 'ciFailureTriageAdditionalRules'
  | 'suggesterAdditionalRules'
  | 'announcerAdditionalRules'
  | 'securityAuditorAdditionalRules'
  | 'codeQualityAuditorAdditionalRules'
  | 'mergeAnnouncerAdditionalRules'
  | 'reviewerEnvironmentIds'
  | 'reviewerCollaborators'
  | 'reviewerExcludedAuthors'
  | 'conflictResolverLabel'
  | 'conflictResolverMaxPrAgeDays'
  | 'conflictResolverInstructions'
  | 'callRoomoteViaEmojiName'
  | 'callRoomoteViaEmojiInstructions'
  | 'channelAutoStartSlackChannels'
  | 'channelAutoStartDiscordChannels'
  | 'channelAutoStartInstructions'
  | 'channelAutoStartLaunchCriteria'
  | 'managerSlackChannel'
  | 'managerDiscordChannel'
  | 'managerStatsSlackChannel'
  | 'providerUsageLimitSlackChannel'
  | 'suggesterSlackChannel'
  | 'announcerSlackChannel'
  | 'platformIssueSlackChannel'
  | 'sentryTriageSlackChannel'
  | 'dependabotTriageSlackChannel'
  | 'codeqlTriageSlackChannel'
  | 'securityAuditorSlackChannel'
  | 'codeQualityAuditorSlackChannel'
  | 'ciFailureTriageSlackChannel'
  | 'managerStatsDiscordChannel'
  | 'providerUsageLimitDiscordChannel'
  | 'sentryTriageDiscordChannel'
  | 'dependabotTriageDiscordChannel'
  | 'codeqlTriageDiscordChannel'
  | 'securityAuditorDiscordChannel'
  | 'codeQualityAuditorDiscordChannel'
  | 'ciFailureTriageDiscordChannel'
  | AutomationDestinationEmailField
  | 'suggesterDiscordChannel'
  | 'announcerDiscordChannel'
  | 'platformIssueDiscordChannel'
  | 'suggesterUseTelegram'
  | 'suggesterUseTeams'
  | 'sentryTriageProjectSlugs'
  | 'suggesterInstructions'
  | 'announcerInstructions'
  | 'reviewerInstructions'
  | 'issueFixerInstructions';

export type BackgroundAgentFieldErrors = Partial<
  Record<BackgroundAgentFieldErrorKey, string>
>;

export type SlackChannelFieldErrorKey = Extract<
  BackgroundAgentFieldErrorKey,
  | 'channelAutoStartSlackChannels'
  | 'managerSlackChannel'
  | 'managerStatsSlackChannel'
  | 'providerUsageLimitSlackChannel'
  | 'suggesterSlackChannel'
  | 'announcerSlackChannel'
  | 'platformIssueSlackChannel'
  | 'sentryTriageSlackChannel'
  | 'dependabotTriageSlackChannel'
  | 'codeqlTriageSlackChannel'
  | 'securityAuditorSlackChannel'
  | 'codeQualityAuditorSlackChannel'
  | 'ciFailureTriageSlackChannel'
>;

export type DiscordChannelFieldErrorKey = Extract<
  BackgroundAgentFieldErrorKey,
  | 'managerDiscordChannel'
  | 'managerStatsDiscordChannel'
  | 'providerUsageLimitDiscordChannel'
  | 'sentryTriageDiscordChannel'
  | 'dependabotTriageDiscordChannel'
  | 'codeqlTriageDiscordChannel'
  | 'securityAuditorDiscordChannel'
  | 'codeQualityAuditorDiscordChannel'
  | 'ciFailureTriageDiscordChannel'
  | 'suggesterDiscordChannel'
  | 'announcerDiscordChannel'
  | 'platformIssueDiscordChannel'
>;

export type AutomationDiscordChannelOption = {
  id: string;
  name: string;
  label: string;
  guildId: string;
  guildName: string | null;
};

export interface SlackChannelAccessWarnings {
  channelAutoStartSlackChannels: string[];
  managerSlackChannel: string | null;
  managerStatsSlackChannel: string | null;
  providerUsageLimitSlackChannel: string | null;
  suggesterSlackChannel: string | null;
  announcerSlackChannel: string | null;
  platformIssueSlackChannel: string | null;
  sentryTriageSlackChannel: string | null;
  dependabotTriageSlackChannel: string | null;
  codeqlTriageSlackChannel: string | null;
  securityAuditorSlackChannel: string | null;
  codeQualityAuditorSlackChannel: string | null;
  ciFailureTriageSlackChannel: string | null;
}

export interface SlackChannelDisplayNames {
  channelAutoStartSlackChannels: Record<string, string | null>;
  managerSlackChannel: string | null;
  managerStatsSlackChannel: string | null;
  providerUsageLimitSlackChannel: string | null;
  suggesterSlackChannel: string | null;
  announcerSlackChannel: string | null;
  platformIssueSlackChannel: string | null;
  sentryTriageSlackChannel: string | null;
  dependabotTriageSlackChannel: string | null;
  codeqlTriageSlackChannel: string | null;
  securityAuditorSlackChannel: string | null;
  codeQualityAuditorSlackChannel: string | null;
  ciFailureTriageSlackChannel: string | null;
}

export const MANAGER_REPORTING_AUTOMATION_KEYS = [
  'manager_stats',
  'provider_usage_limit',
  'sentry_triage',
  'dependabot_triage',
  'codeql_triage',
  'security_auditor',
  'code_quality_auditor',
  'ci_failure_triage',
  'merge_announcer',
  'suggester',
  'announcer',
  'platform_issue_alerts',
  'release_announcements',
] as const satisfies readonly BackgroundAutomationKey[];

export type ManagerReportingAutomationKey =
  (typeof MANAGER_REPORTING_AUTOMATION_KEYS)[number];

export interface ResolvedAutomationDestinationSummary {
  provider: CommunicationProvider;
  channelId: string;
  source: 'automation_target' | 'manager_channel' | 'primary_conversation';
  displayName: string | null;
}

export type ResolvedAutomationDestinations = Record<
  ManagerReportingAutomationKey,
  ResolvedAutomationDestinationSummary | null
>;

export interface ChannelAutoStartInputRow {
  channelId?: string | null;
  slackChannel: string | null;
  instructions: string | null;
  launchMode?: ChannelAutoStartLaunchMode | null;
  launchCriteria?: string | null;
}

export interface ChannelAutoStartDiscordInputRow {
  channelId: string | null;
  instructions: string | null;
  launchMode?: ChannelAutoStartLaunchMode | null;
  launchCriteria?: string | null;
}

type ScheduleOnlyAutomationInputFields = Partial<
  Record<
    ScheduleOnlyBackgroundAutomationFrequencyField,
    ScheduleOnlyBackgroundAutomationFrequency
  >
>;

type AutomationDestinationEmailInputFields = Partial<
  Record<AutomationDestinationEmailField, string | null>
>;

export interface ResolvedChannelAutoStartRow {
  channelId: string;
  channelName: string | null;
  instructions: string | null;
  launchMode: ChannelAutoStartLaunchMode;
  launchCriteria: string | null;
}

export interface ResolvedChannelAutoStartDiscordRow {
  channelId: string;
  instructions: string | null;
  launchMode: ChannelAutoStartLaunchMode;
  launchCriteria: string | null;
}

export interface UpdateBackgroundAgentSettingsInput
  extends
    ScheduleOnlyAutomationInputFields,
    AutomationDestinationEmailInputFields {
  savingAutomation:
    | 'callRoomoteViaEmoji'
    | 'channelAutoStart'
    | 'managerChannel'
    | 'managerStats'
    | 'providerUsageLimit'
    | 'reviewer'
    | 'conflictResolver'
    | 'suggester'
    | 'sentryTriage'
    | 'dependabotTriage'
    | 'codeqlTriage'
    | ScheduleOnlyBackgroundAutomationId
    | 'announcer'
    | 'platformIssueAlerts'
    | 'releaseAnnouncements';
  reviewerEnabled: boolean;
  reviewerEnvironmentScope: NonNullable<PrReviewSettings['environmentScope']>;
  reviewerEnvironmentIds: string[];
  reviewerAuthorReviewMode: NonNullable<PrReviewSettings['authorReviewMode']>;
  reviewerCollaborators: string[];
  reviewerExcludedAuthors: string | null;
  reviewerReviewAllPullRequestAuthors: boolean;
  reviewerReviewOnCommit: boolean;
  reviewerReviewDraftPrs: boolean;
  reviewerPublishGithubCheck: boolean;
  reviewerInstructions?: string | null;
  reviewerRelayReviewResultsToTask: boolean;
  reviewerRelayUserIds: string[];
  conflictResolverFrequency: ConflictResolverFrequency;
  conflictResolverMaxPrAgeDays?: ConflictResolverMaxPrAgeDays;
  conflictResolverLabel: string;
  conflictResolverInstructions: string | null;
  callRoomoteViaEmojiEnabled?: boolean;
  callRoomoteViaEmojiName?: string | null;
  callRoomoteViaEmojiInstructions?: string | null;
  issueFixerInstructions?: string | null;
  ciFailureTriageAdditionalRules?: string | null;
  suggesterAdditionalRules?: string | null;
  announcerAdditionalRules?: string | null;
  securityAuditorAdditionalRules?: string | null;
  codeQualityAuditorAdditionalRules?: string | null;
  mergeAnnouncerAdditionalRules?: string | null;
  channelAutoStartSlackChannels?: ChannelAutoStartInputRow[];
  channelAutoStartDiscordChannels?: ChannelAutoStartDiscordInputRow[];
  channelAutoStartEnabled?: boolean;
  channelAutoStartSlackChannel?: string | null;
  channelAutoStartInstructions?: string | null;
  managerSlackChannel?: string | null;
  managerDiscordChannel?: string | null;
  defaultDestinationProvider?: AutomationDestinationProvider | null;
  defaultDestinationMode?: 'channel' | 'direct_message';
  defaultDestinationChannelId?: string | null;
  managerStatsFrequency?: ManagerStatsFrequency;
  managerStatsSlackChannel?: string | null;
  managerStatsDiscordChannel?: string | null;
  providerUsageLimitFrequency?: ProviderUsageLimitFrequency;
  providerUsageLimitThreshold?: number;
  providerUsageLimitSlackChannel?: string | null;
  providerUsageLimitDiscordChannel?: string | null;
  sentryTriageFrequency?: SentryTriageFrequency;
  sentryTriageSlackChannel?: string | null;
  sentryTriageDiscordChannel?: string | null;
  sentryTriageProjectSlugs?: string | null;
  dependabotTriageFrequency?: DependabotTriageFrequency;
  dependabotTriageSlackChannel?: string | null;
  dependabotTriageDiscordChannel?: string | null;
  codeqlTriageFrequency?: CodeqlTriageFrequency;
  codeqlTriageSlackChannel?: string | null;
  codeqlTriageDiscordChannel?: string | null;
  suggesterFrequency: SuggesterFrequency;
  suggesterSlackChannel: string | null;
  suggesterDiscordChannel?: string | null;
  suggesterUseTelegram?: boolean;
  suggesterUseTeams?: boolean;
  suggesterInstructions: string | null;
  announcerFrequency: AnnouncerFrequency;
  announcerSlackChannel: string | null;
  announcerDiscordChannel?: string | null;
  announcerInstructions: string | null;
  platformIssueAlertsEnabled?: boolean;
  platformIssueSlackChannel: string | null;
  platformIssueDiscordChannel?: string | null;
  releaseAnnouncementsEnabled?: boolean;
  releaseAnnouncementsTargetProvider?: AutomationDestinationProvider | null;
  releaseAnnouncementsTargetMode?: 'channel' | 'direct_message';
  releaseAnnouncementsTargetChannelId?: string | null;
  securityAuditorSlackChannel?: string | null;
  securityAuditorDiscordChannel?: string | null;
  codeQualityAuditorSlackChannel?: string | null;
  codeQualityAuditorDiscordChannel?: string | null;
  ciFailureTriageSlackChannel?: string | null;
  ciFailureTriageDiscordChannel?: string | null;
  mergeAnnouncerTargetProvider?: AutomationDestinationProvider | null;
  mergeAnnouncerTargetMode?: 'channel' | 'direct_message';
  mergeAnnouncerTargetChannelId?: string | null;
}
