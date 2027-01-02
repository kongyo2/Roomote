import type { TriggerableBackgroundAutomationKey } from '@roomote/types';

export enum ScheduledJobName {
  Heartbeat = 'Heartbeat',
  RefreshSnapshots = 'RefreshSnapshots',
  RebuildRetiredSnapshots = 'RebuildRetiredSnapshots',
  SleepCheck = 'SleepCheck',
  PullRequestAnalyticsSync = 'PullRequestAnalyticsSync',
  InstancePing = 'InstancePing',
  WebhookCleanup = 'WebhookCleanup',
  StandbyRetention = 'StandbyRetention',
  CustomAutomations = 'custom_automations',
  PrReviewNotificationDispatch = 'PrReviewNotificationDispatch',
  BrainOutboxDrain = 'BrainOutboxDrain',
  BrainCollectors = 'BrainCollectors',
  BrainMaintenance = 'BrainMaintenance',
  SessionsReconcile = 'SessionsReconcile',
  ThreadFooterRefresh = 'ThreadFooterRefresh',
  WebTaskInitiatorSettleNotification = 'WebTaskInitiatorSettleNotification',
  SessionAttentionNotification = 'SessionAttentionNotification',
  SessionTitleRefresh = 'SessionTitleRefresh',
  ReleaseAnnouncements = 'ReleaseAnnouncements',
}

export type ScheduledAutomationJobName = Exclude<
  TriggerableBackgroundAutomationKey,
  | 'ci_failure_triage'
  | 'issue_fixer'
  | 'merge_announcer'
  | 'release_announcements'
>;

export type SchedulerJobName = ScheduledJobName | ScheduledAutomationJobName;
