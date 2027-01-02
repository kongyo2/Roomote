export type ConflictResolverFrequency =
  | 'off'
  | 'on_demand'
  | 'every_hour'
  | 'every_6_hours'
  | 'daily';

export type SuggesterFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';

export type AnnouncerFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';

export type ManagerStatsFrequency = 'off' | 'daily' | 'weekly' | 'monthly';

export type ProviderUsageLimitFrequency = 'off' | 'on_demand' | 'every_hour';

export const DEFAULT_PROVIDER_USAGE_LIMIT_FREQUENCY: ProviderUsageLimitFrequency =
  'every_hour';
export const DEFAULT_PROVIDER_USAGE_LIMIT_THRESHOLD = 85;
export const PROVIDER_USAGE_LIMIT_THRESHOLDS = [
  5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95,
] as const;
export type ProviderUsageLimitThreshold =
  (typeof PROVIDER_USAGE_LIMIT_THRESHOLDS)[number];

export function isProviderUsageLimitThreshold(
  value: number,
): value is ProviderUsageLimitThreshold {
  return (PROVIDER_USAGE_LIMIT_THRESHOLDS as readonly number[]).includes(value);
}

export type SentryTriageFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';

export type DependabotTriageFrequency =
  | 'off'
  | 'on_demand'
  | 'daily'
  | 'weekly';

export type CodeqlTriageFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';
export const SCHEDULE_ONLY_BACKGROUND_AUTOMATION_FREQUENCIES = [
  'off',
  'on_demand',
  'every_hour',
  'every_6_hours',
  'daily',
  'weekly',
] as const;
export type ScheduleOnlyBackgroundAutomationFrequency =
  (typeof SCHEDULE_ONLY_BACKGROUND_AUTOMATION_FREQUENCIES)[number];
export const CHANNEL_AUTO_START_LAUNCH_MODES = ['always_start'] as const;

export type ChannelAutoStartLaunchMode =
  (typeof CHANNEL_AUTO_START_LAUNCH_MODES)[number];

export const DEFAULT_CHANNEL_AUTO_START_LAUNCH_MODE: ChannelAutoStartLaunchMode =
  'always_start';

export function isChannelAutoStartLaunchMode(
  value: string,
): value is ChannelAutoStartLaunchMode {
  return (CHANNEL_AUTO_START_LAUNCH_MODES as readonly string[]).includes(value);
}

export function isScheduleOnlyBackgroundAutomationFrequency(
  value: string,
): value is ScheduleOnlyBackgroundAutomationFrequency {
  return (
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_FREQUENCIES as readonly string[]
  ).includes(value);
}

export type CustomAutomationScheduleMode =
  | ScheduleOnlyBackgroundAutomationFrequency
  | 'on_demand'
  | 'cron';

export const CUSTOM_AUTOMATION_EXECUTION_MODES = [
  'sandbox_task',
  'fast',
] as const;
export type CustomAutomationExecutionMode =
  (typeof CUSTOM_AUTOMATION_EXECUTION_MODES)[number];

export const CUSTOM_AUTOMATION_NAME_MAX_LENGTH = 100;

export const CUSTOM_AUTOMATION_PROMPT_MAX_LENGTH = 16_000;
export const CUSTOM_AUTOMATION_LAUNCH_CRITERIA_MAX_LENGTH = 4_000;
export const CUSTOM_AUTOMATION_CRON_MAX_LENGTH = 200;
export const CUSTOM_AUTOMATION_MODEL_MAX_LENGTH = 200;
export type SecurityAuditorFrequency =
  ScheduleOnlyBackgroundAutomationFrequency;

export type CodeQualityAuditorFrequency =
  ScheduleOnlyBackgroundAutomationFrequency;

export type CiFailureTriageFrequency = 'off' | 'daily';

export type IssueFixerFrequency = 'off' | 'daily';

export type MergeAnnouncerFrequency = 'off' | 'daily';

export const USER_FACING_AUTOMATION_KEYS = [
  'review_code',
  'conflict_resolver',
  'suggester',
  'announcer',
  'call_roomote_via_emoji',
  'slack_channel_auto_start',
  'manager_stats',
  'provider_usage_limit',
  'platform_issue_alerts',
  'release_announcements',
  'sentry_triage',
  'dependabot_triage',
  'vulnerability_watch',
  'codeql_triage',
  'issue_fixer',
  'security_auditor',
  'code_quality_auditor',
  'ci_failure_triage',
  'merge_announcer',
] as const;

export const INTERNAL_AUTOMATION_KEYS = [
  'snapshot_refresh',
  'mcp_recommendations',
  'slack_workflow',
  'custom_automation',
] as const;

export const BACKGROUND_AUTOMATION_KEYS = [
  ...USER_FACING_AUTOMATION_KEYS,
  ...INTERNAL_AUTOMATION_KEYS,
] as const;

export type BackgroundAutomationKey =
  (typeof BACKGROUND_AUTOMATION_KEYS)[number];

export type InternalAutomationKey = (typeof INTERNAL_AUTOMATION_KEYS)[number];

const INTERNAL_AUTOMATION_KEY_SET = new Set<string>(INTERNAL_AUTOMATION_KEYS);

export function isInternalAutomationKey(
  key: BackgroundAutomationKey,
): key is InternalAutomationKey {
  return INTERNAL_AUTOMATION_KEY_SET.has(key);
}

export function isBackgroundAutomationKey(
  value: string,
): value is BackgroundAutomationKey {
  return (BACKGROUND_AUTOMATION_KEYS as readonly string[]).includes(value);
}

export type BackgroundAutomationProvider =
  | 'slack'
  | 'teams'
  | 'telegram'
  | 'discord'
  | 'email'
  | 'sentry';

export type BackgroundAutomationTargetKind =
  | 'slack_channel'
  | 'slack_user'
  | 'teams_channel'
  | 'teams_user'
  | 'telegram_chat'
  | 'telegram_user'
  | 'discord_channel'
  | 'discord_user'
  | 'email_user'
  | 'sentry_project';

export function isBackgroundAutomationUserTargetKind(
  value: unknown,
): value is
  | 'slack_user'
  | 'teams_user'
  | 'telegram_user'
  | 'discord_user'
  | 'email_user' {
  return (
    value === 'slack_user' ||
    value === 'teams_user' ||
    value === 'telegram_user' ||
    value === 'discord_user' ||
    value === 'email_user'
  );
}

export type AutomationCapableCommunicationProvider = Exclude<
  CommunicationProvider,
  'agentmail'
>;

export type AutomationDestinationProvider =
  | AutomationCapableCommunicationProvider
  | 'email';

export const communicationAutomationTargetKinds = {
  slack: { channel: 'slack_channel', direct_message: 'slack_user' },
  discord: { channel: 'discord_channel', direct_message: 'discord_user' },
  teams: { channel: 'teams_channel', direct_message: 'teams_user' },
  telegram: { channel: 'telegram_chat', direct_message: 'telegram_user' },
} as const satisfies Record<
  AutomationCapableCommunicationProvider,
  Record<'channel' | 'direct_message', BackgroundAutomationTargetKind>
>;

export function getAutomationTargetKind(
  provider: AutomationDestinationProvider,
  mode: 'channel' | 'direct_message',
): BackgroundAutomationTargetKind {
  if (provider === 'email') {
    if (mode !== 'direct_message') {
      throw new Error(
        'Email automation destinations must use direct message mode.',
      );
    }
    return 'email_user';
  }
  return getCommunicationAutomationTargetKind(provider, mode);
}

export function getCommunicationAutomationTargetKind(
  provider: AutomationCapableCommunicationProvider,
  mode: 'channel' | 'direct_message',
): BackgroundAutomationTargetKind {
  return communicationAutomationTargetKinds[provider][mode];
}

export function isCommunicationAutomationTarget(
  target: Pick<AutomationTarget, 'provider' | 'targetKind'>,
): target is Pick<AutomationTarget, 'provider' | 'targetKind'> & {
  provider: AutomationCapableCommunicationProvider;
} {
  if (!(target.provider in communicationAutomationTargetKinds)) {
    return false;
  }
  const kinds =
    communicationAutomationTargetKinds[
      target.provider as AutomationCapableCommunicationProvider
    ];
  return (
    target.targetKind === kinds.channel ||
    target.targetKind === kinds.direct_message
  );
}

export function buildChannelAutomationTarget(
  provider: Exclude<AutomationDestinationProvider, 'email'>,
  channelId: string,
): AutomationTarget {
  return {
    provider,
    targetKind: getCommunicationAutomationTargetKind(provider, 'channel'),
    externalRef: channelId,
  };
}

export function isAutomationDestinationTarget(
  target: Pick<AutomationTarget, 'provider' | 'targetKind'>,
): boolean {
  return (
    isCommunicationAutomationTarget(target) ||
    (target.provider === 'email' && target.targetKind === 'email_user')
  );
}

export const AUTOMATION_TARGET_EMAIL_IDENTITY_KEY = 'emailIdentityId';

export function getAutomationTargetEmailIdentityId(
  target:
    | Partial<Pick<AutomationTarget, 'provider' | 'metadata'>>
    | null
    | undefined,
): string | null {
  if (target?.provider !== 'email') return null;
  const identityId = target.metadata?.[AUTOMATION_TARGET_EMAIL_IDENTITY_KEY];
  return typeof identityId === 'string' && identityId ? identityId : null;
}

export type AutomationTarget = {
  provider: BackgroundAutomationProvider;
  targetKind: BackgroundAutomationTargetKind;
  externalRef: string;
  metadata?: Record<string, unknown>;
};

export type OptionalAutomationTarget = AutomationTarget | Record<string, never>;

export function isConfiguredAutomationTarget(
  target: OptionalAutomationTarget | null | undefined,
): target is AutomationTarget {
  return Boolean(target?.provider && target?.targetKind && target?.externalRef);
}

export type AutomationScanCursor = {
  mergedAt: string;
  factId?: string;
  externalPullRequestId?: number;
};

type ScheduleOnlyBackgroundAutomationDefinition = {
  id: string;
  label: string;
  hashAliases: readonly string[];
  automationKey: BackgroundAutomationKey;
  frequencyField: `${string}Frequency`;
  lastRunAtField: `${string}LastRunAt`;
  scanCursorField: `${string}ScanCursor`;
  defaultFrequency: ScheduleOnlyBackgroundAutomationFrequency;
  requiresManagerChannel: true;
  suggestionSource: string;
};

export const SCHEDULE_ONLY_BACKGROUND_AUTOMATIONS = {
  securityAuditor: {
    id: 'securityAuditor',
    label: 'Security Auditor',
    hashAliases: ['security-auditor', 'securityauditor'],
    automationKey: 'security_auditor',
    frequencyField: 'securityAuditorFrequency',
    lastRunAtField: 'securityAuditorLastRunAt',
    scanCursorField: 'securityAuditorScanCursor',
    defaultFrequency: 'off',
    requiresManagerChannel: true,
    suggestionSource: 'security',
  },
  codeQualityAuditor: {
    id: 'codeQualityAuditor',
    label: 'Code Quality Auditor',
    hashAliases: ['code-quality-auditor', 'codequalityauditor'],
    automationKey: 'code_quality_auditor',
    frequencyField: 'codeQualityAuditorFrequency',
    lastRunAtField: 'codeQualityAuditorLastRunAt',
    scanCursorField: 'codeQualityAuditorScanCursor',
    defaultFrequency: 'off',
    requiresManagerChannel: true,
    suggestionSource: 'code_quality',
  },
  ciFailureTriage: {
    id: 'ciFailureTriage',
    label: 'CI Failure Triage',
    hashAliases: ['ci-failure-triage', 'cifailuretriage'],
    automationKey: 'ci_failure_triage',
    frequencyField: 'ciFailureTriageFrequency',
    lastRunAtField: 'ciFailureTriageLastRunAt',
    scanCursorField: 'ciFailureTriageScanCursor',
    defaultFrequency: 'off',
    requiresManagerChannel: true,
    suggestionSource: 'ci_failure',
  },
  issueFixer: {
    id: 'issueFixer',
    label: 'Triage Issues',
    hashAliases: [
      'issue-fixer',
      'issuefixer',
      'fix-issues',
      'fixissues',
      'triage-issues',
      'triageissues',
      'triage-github-issues',
      'triagegithubissues',
    ],
    automationKey: 'issue_fixer',
    frequencyField: 'issueFixerFrequency',
    lastRunAtField: 'issueFixerLastRunAt',
    scanCursorField: 'issueFixerScanCursor',
    defaultFrequency: 'off',
    requiresManagerChannel: true,
    suggestionSource: 'issue_fixer',
  },
  mergeAnnouncer: {
    id: 'mergeAnnouncer',
    label: 'Merge announcer',
    hashAliases: ['merge-announcer', 'mergeannouncer'],
    automationKey: 'merge_announcer',
    frequencyField: 'mergeAnnouncerFrequency',
    lastRunAtField: 'mergeAnnouncerLastRunAt',
    scanCursorField: 'mergeAnnouncerScanCursor',
    defaultFrequency: 'off',
    requiresManagerChannel: true,
    suggestionSource: 'merge_announcer',
  },
} as const satisfies Record<string, ScheduleOnlyBackgroundAutomationDefinition>;

export type ScheduleOnlyBackgroundAutomationId =
  keyof typeof SCHEDULE_ONLY_BACKGROUND_AUTOMATIONS;
export type ScheduleOnlyBackgroundAutomationMetadata =
  (typeof SCHEDULE_ONLY_BACKGROUND_AUTOMATIONS)[ScheduleOnlyBackgroundAutomationId];
export type ScheduleOnlyBackgroundAutomationFrequencyField =
  ScheduleOnlyBackgroundAutomationMetadata['frequencyField'];
export type ScheduleOnlyBackgroundAutomationLastRunAtField =
  ScheduleOnlyBackgroundAutomationMetadata['lastRunAtField'];
export type ScheduleOnlyBackgroundAutomationScanCursorField =
  ScheduleOnlyBackgroundAutomationMetadata['scanCursorField'];
export type ScheduleOnlyBackgroundAutomationSuggestionSource =
  ScheduleOnlyBackgroundAutomationMetadata['suggestionSource'];

export const SCHEDULE_ONLY_BACKGROUND_AUTOMATION_IDS = Object.keys(
  SCHEDULE_ONLY_BACKGROUND_AUTOMATIONS,
) as ScheduleOnlyBackgroundAutomationId[];

export const SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST = Object.values(
  SCHEDULE_ONLY_BACKGROUND_AUTOMATIONS,
) as ScheduleOnlyBackgroundAutomationMetadata[];

const AUTOMATION_KEYS_WITH_HISTORICAL_THREAD_FEEDBACK = [
  'sentry_triage',
  'dependabot_triage',
  'codeql_triage',
  'issue_fixer',
  'security_auditor',
  'code_quality_auditor',
  'ci_failure_triage',
] as const satisfies readonly BackgroundAutomationKey[];

const AUTOMATION_KEYS_WITH_HISTORICAL_THREAD_FEEDBACK_SET =
  new Set<BackgroundAutomationKey>(
    AUTOMATION_KEYS_WITH_HISTORICAL_THREAD_FEEDBACK,
  );

export function supportsHistoricalThreadFeedback(
  automationKey: BackgroundAutomationKey,
): boolean {
  return AUTOMATION_KEYS_WITH_HISTORICAL_THREAD_FEEDBACK_SET.has(automationKey);
}

export type BackgroundAgentSettingsLike = Record<string, unknown>;

export function getBackgroundAgentFrequencyValues(
  settings: BackgroundAgentSettingsLike,
): string[] {
  return Object.entries(settings).reduce<string[]>((values, [key, value]) => {
    if (key.endsWith('Frequency') && typeof value === 'string') {
      values.push(value);
    }

    return values;
  }, []);
}

export function hasEnabledBackgroundAgents(
  settings: BackgroundAgentSettingsLike,
): boolean {
  return (
    settings.channelAutoStartEnabled === true ||
    getBackgroundAgentFrequencyValues(settings).some((value) => value !== 'off')
  );
}
import type { CommunicationProvider } from './communication';
