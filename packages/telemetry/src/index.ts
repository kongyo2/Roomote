export type TelemetryPropertyValue =
  | string
  | number
  | boolean
  | null
  | string[];

export type TelemetryEventProperties = Record<string, TelemetryPropertyValue>;

export interface TelemetryEventInput {
  event: string;
  properties?: TelemetryEventProperties;
  timestamp?: string;
}

export const PAGEVIEW_EVENT = '$pageview';

export const TELEMETRY_EVENT_NAME_PATTERN = /^[$a-z][a-z0-9_]{0,99}$/;

export const MAX_TELEMETRY_BATCH_SIZE = 20;

export const ACTIVATION_ENVIRONMENT_SOURCES = [
  'setup',
  'settings',
  'mcp',
] as const;

export type ActivationEnvironmentSource =
  (typeof ACTIVATION_ENVIRONMENT_SOURCES)[number];

export const ACTIVATION_SETUP_MILESTONES = [
  'welcome',
  'authed',
  'comms_configured',
  'comms_authed',
  'source_control_configured',
  'source_control_authed',
  'integrations_decided',
  'inference_configured',
  'sandbox_configured',
] as const;

export type ActivationSetupMilestone =
  (typeof ACTIVATION_SETUP_MILESTONES)[number];

export type ActivationSetupMilestoneProperties = {
  provider?: string;
  preexisting?: boolean;
};

export function buildActivationSetupMilestoneProperties(
  properties: ActivationSetupMilestoneProperties,
): TelemetryEventProperties | undefined {
  if (
    properties.provider === undefined &&
    properties.preexisting === undefined
  ) {
    return undefined;
  }

  return {
    ...(properties.provider === undefined
      ? {}
      : { provider: properties.provider }),
    ...(properties.preexisting === undefined
      ? {}
      : { preexisting: properties.preexisting }),
  };
}

export type ActivationTaskProperties = {
  workflow: string;
  surface: string;
  trigger: string;
  harness: string | null;
  model: string | null;
  computeProvider: string | null;
};

export function buildActivationTaskProperties(
  properties: ActivationTaskProperties,
): TelemetryEventProperties {
  return {
    workflow: properties.workflow,
    surface: properties.surface,
    trigger: properties.trigger,
    harness: properties.harness,
    model: properties.model,
    computeProvider: properties.computeProvider,
  };
}

export function buildActivationPrMergedProperties(properties: {
  provider: string;
  workflow: string;
  surface: string;
}): TelemetryEventProperties {
  return {
    provider: properties.provider,
    workflow: properties.workflow,
    surface: properties.surface,
  };
}

export type ActivationAutomationAction = 'enabled' | 'disabled';

export type ActivationAutomation =
  | 'call_roomote_via_emoji'
  | 'slack_channel_auto_start'
  | 'review_code'
  | 'conflict_resolver'
  | 'manager_stats'
  | 'provider_usage_limit'
  | 'release_announcements'
  | 'sentry_triage'
  | 'dependabot_triage'
  | 'vulnerability_watch'
  | 'codeql_triage'
  | 'issue_fixer'
  | 'security_auditor'
  | 'code_quality_auditor'
  | 'ci_failure_triage'
  | 'merge_announcer'
  | 'suggester'
  | 'announcer'
  | 'platform_issue_alerts';

export function buildActivationAutomationProperties(
  automation: ActivationAutomation,
): TelemetryEventProperties {
  return { automation };
}

export type ActivationCustomAutomationAction = 'created' | 'deleted';
export type ActivationAutomationDestinationProvider =
  | 'slack'
  | 'discord'
  | 'teams'
  | 'telegram'
  | 'email';

export function toActivationAutomationDestinationProvider(
  provider: string | null | undefined,
): ActivationAutomationDestinationProvider | null {
  return provider === 'slack' ||
    provider === 'discord' ||
    provider === 'teams' ||
    provider === 'telegram' ||
    provider === 'email'
    ? provider
    : null;
}

export function buildActivationCustomAutomationProperties(
  destinationProvider: ActivationAutomationDestinationProvider | null,
): TelemetryEventProperties {
  return { destinationProvider };
}

export interface PingEvent {
  event: string;
  distinctId: string;
  timestamp: string;
  properties?: TelemetryEventProperties;
}

export interface PingEventsRequest {
  instanceId: string;
  appVersion: string;
  sentAt: string;
  events: PingEvent[];
}

export interface PingInstanceReportRequest {
  instanceId: string;
  appVersion: string;
  cloud: boolean;
  sentAt: string;
  report: Record<string, unknown>;
}

export interface PingPlatformIssueSubmission {
  reportId: string;
  instanceId: string;
  appVersion: string;
  submittedAt: string;
  report: {
    title: string;
    summary: string;
    taskUrl: string;
  };
}
