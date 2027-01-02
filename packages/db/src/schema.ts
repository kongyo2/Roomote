import {
  pgTable,
  text,
  timestamp,
  integer,
  real,
  jsonb,
  uuid,
  index,
  bigint,
  boolean,
  unique,
  primaryKey,
  check,
  uniqueIndex,
  foreignKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import type {
  VulnerabilityDependency,
  VulnerabilityEvidence,
  VulnerabilityFeedCursor,
  VulnerabilityFindingState,
} from '@roomote/types';

export const vulnerabilityWatchState = pgTable('vulnerability_watch_state', {
  id: text('id').primaryKey(),
  cursor: jsonb('cursor').$type<VulnerabilityFeedCursor>(),
  leaseToken: uuid('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  error: text('error'),
  notificationHash: text('notification_hash'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const vulnerabilityInventories = pgTable('vulnerability_inventories', {
  repositoryId: uuid('repository_id')
    .primaryKey()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  revision: text('revision').notNull(),
  fingerprint: text('fingerprint').notNull(),
  dependencies: jsonb('dependencies')
    .$type<VulnerabilityDependency[]>()
    .notNull(),
  gaps: jsonb('gaps').$type<string[]>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const vulnerabilityFindings = pgTable(
  'vulnerability_findings',
  {
    id: text('id').primaryKey(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    packageKey: text('package_key').notNull(),
    revision: text('revision').notNull(),
    evidence: jsonb('evidence').$type<VulnerabilityEvidence[]>().notNull(),
    fingerprint: text('fingerprint').notNull(),
    dispatchedFingerprint: text('dispatched_fingerprint'),
    state: text('state')
      .$type<VulnerabilityFindingState>()
      .notNull()
      .default('investigating'),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    note: text('note'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('vulnerability_findings_repository_idx').on(table.repositoryId),
  ],
);

import type {
  TaskPayloadKind,
  TaskWorkflow,
  TaskSurface,
  TaskTrigger,
  TaskVisibility,
  TaskState,
  SessionGoalStatus,
  TaskInitiatorKind,
  CommitAuthorKind,
  RunKind,
  RunStatus,
  TaskPayload,
  SessionStatusJudgmentOutcome,
  RequestedWorkKind,
  RequestedWorkKindSource,
  ComputeProvider,
  ComputeProviderLaunchMode,
  DeploymentAccessPolicy,
  DeploymentComputeConfig,
  DeploymentModelConfig,
  StoredModelFallbackConfig,
  CodingHarness,
  RunEventDetails,
  RunEventSource,
  RunEventType,
  EnvironmentConfig,
  EnvironmentSetupState,
  TaskMessageEventType,
  TaskMessageRole,
  TaskMessageProtocol,
  TaskMessageContentBlock,
  TaskMessageMetadata,
  TaskMessagePayload,
  McpConnectionAuthConfig,
  CustomMcpServerAuthType,
  CustomMcpServerStdioConfig,
  OAuthServerMetadata,
  SetupNewState,
  LinearPendingSelectionStep,
  AutomationScanCursor,
  AutomationTarget,
  OptionalAutomationTarget,
  CustomAutomationExecutionMode,
  BackgroundAutomationKey,
  PlatformIssueReport,
  WorkspaceReadiness,
  ComputeProviderUsageLifecycleAction,
  ComputeProviderUsageMeasurementSource,
  SuggestionCategory,
  SuggestionPriority,
  AutomationWorkItemDisposition,
  WorkItemKind,
  WorkItemStatus,
  TrackedMessageSurface,
  TrackedMessageKind,
  McpConnectionRole,
  SourceControlProvider,
  CredentialEgressDenialReason,
  CredentialEgressMethod,
  CredentialEgressPhase,
  CredentialEgressRevocationKind,
  TaskModelSettings,
  UserTaskModelMapping,
  WorkspaceRoutingSettings,
  TaskRunErrorCode,
  UserRole,
  RepositoryAutomationSignals,
  McpToolAccessMode,
  FastAgentParent,
  FastAgentSurface,
  ReasoningEffort,
  SessionManualStatus,
  SessionStatus,
  SessionPrivacy,
  SessionWakeupReportPolicy,
  SessionWakeupSchedule,
  SessionWakeupStatus,
  AutomationResultPriority,
  AutomationResultVisibility,
  CustomAutomationLaunchCriteriaAnswers,
  CustomAutomationLaunchCriteriaOutcomes,
  CustomAutomationLaunchCriteriaSnapshot,
  CustomAutomationRunWhen,
} from '@roomote/types';
import { DEFAULT_TASK_ARTIFACT_TYPE } from '@roomote/types';

import { encryptedJson, encryptedText } from './lib/custom-types';
import type {
  SetupQualificationBlockReason,
  SetupQualificationBlockStatus,
} from './lib/setup-qualification';
import { generateTaskId } from './lib/task-id';

export type LicenseCloudEntitlements = Record<
  string,
  string | number | boolean
>;

export type LicenseCloudState = {
  licenseId: string;
  deploymentId: string;
  activationExpiresAt: string;
  entitlementsVersion: string;
  entitlements: LicenseCloudEntitlements;
  entitlementsExpiresAt: string;
  lastSyncedAt: string;
};

export const users = pgTable(
  'users',
  {
    id: text('id').notNull().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    imageUrl: text('image_url').notNull(),
    entity: jsonb('entity').notNull(),
    metadata: jsonb('metadata').notNull().default({}),
    role: text('role').notNull().default('member').$type<UserRole>(),
    analyticsId: text('analytics_id'),
    cookieConsentedAt: timestamp('cookie_consented_at'),
    onboardingCompletedAt: timestamp('onboarding_completed_at'),
    invitedByInviteId: uuid('invited_by_invite_id'),
    lastSyncAt: timestamp('last_sync_at').notNull().defaultNow(),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('users_email_idx').on(table.email),
    index('users_created_at_idx').on(table.createdAt),
    uniqueIndex('users_analytics_id_unique_idx').on(table.analyticsId),
  ],
);

export const userPersonalizations = pgTable('user_personalizations', {
  userId: text('user_id')
    .notNull()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  manualInstructions: encryptedText('manual_instructions'),
  explicitConversationInstructions: encryptedText(
    'explicit_conversation_instructions',
  ),
  inferredInstructions: encryptedText('inferred_instructions'),
  learnFromConversations: boolean('learn_from_conversations')
    .notNull()
    .default(true),
  version: integer('version').notNull().default(0),
  resetAt: timestamp('reset_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const userTaskModelMappingPresets = pgTable(
  'user_task_model_mapping_presets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    roles: jsonb('roles').$type<UserTaskModelMapping>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_task_model_mapping_presets_owner_name_unique_idx').on(
      table.userId,
      table.nameKey,
    ),
    index('user_task_model_mapping_presets_owner_created_idx').on(
      table.userId,
      table.createdAt,
    ),
  ],
);

export const instanceSkills = pgTable(
  'instance_skills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    content: text('content').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('instance_skills_name_unique_idx').on(table.name)],
);

export const userRelations = relations(users, ({ many }) => ({
  tasks: many(tasks, { relationName: 'taskInitiatorUser' }),
  taskPins: many(taskPins),
  ownedSessions: many(sessions, { relationName: 'sessionOwnerUser' }),
  sessionParticipants: many(sessionParticipants),
  workItems: many(workItems),
  setupQualificationBlocks: many(setupQualificationBlocks),
}));

export const userPersonalizationRelations = relations(
  userPersonalizations,
  ({ one }) => ({
    user: one(users, {
      fields: [userPersonalizations.userId],
      references: [users.id],
    }),
  }),
);

export const deploymentSettings = pgTable('deployment_settings', {
  id: text('id').notNull().primaryKey().default('default'),
  metadata: jsonb('metadata').notNull().default({}),
  taskModelSettings: jsonb('task_model_settings').$type<TaskModelSettings>(),
  workspaceRoutingSettings: jsonb(
    'workspace_routing_settings',
  ).$type<WorkspaceRoutingSettings>(),
  routerDebugProvider: text('router_debug_provider'),
  routerDebugChannelId: text('router_debug_channel_id'),
  routerDebugDisabled: boolean('router_debug_disabled')
    .notNull()
    .default(false),
  routerDebugSlackChannelId: text('router_debug_slack_channel_id'),
  runtimeModelConfig: jsonb(
    'runtime_model_config',
  ).$type<DeploymentModelConfig>(),
  modelFallbackConfig: jsonb(
    'model_fallback_config',
  ).$type<StoredModelFallbackConfig>(),
  runtimeComputeConfig: jsonb(
    'runtime_compute_config',
  ).$type<DeploymentComputeConfig>(),
  accessPolicy: jsonb('access_policy').$type<DeploymentAccessPolicy>(),
  brainEnabled: boolean('brain_enabled'),
  emailOutboundEnabled: boolean('email_outbound_enabled')
    .notNull()
    .default(true),
  sessionDoneWebhookEnabled: boolean('session_done_webhook_enabled')
    .notNull()
    .default(false),
  sessionDoneWebhookUrl: text('session_done_webhook_url'),
  sessionDoneWebhookSecret: encryptedText('session_done_webhook_secret'),
  licenseKey: text('license_key'),
  licenseCloudState: jsonb('license_cloud_state').$type<LicenseCloudState>(),
  instanceAnalyticsId: text('instance_analytics_id'),
  latestKnownVersion: text('latest_known_version'),
  latestVersionCheckedAt: timestamp('latest_version_checked_at'),
  installedReleaseVersion: text('installed_release_version'),
  installedReleaseRecordedAt: timestamp('installed_release_recorded_at'),
  setupCompletedAt: timestamp('setup_completed_at'),
  setupNewState: jsonb('setup_new_state').$type<SetupNewState>(),
  slackOnboardingStage: text('slack_onboarding_stage').$type<
    | 'not_started'
    | 'setup_new_dm_sent'
    | 'setup_new_connected_dm_sent'
    | 'awaiting_task_milestone'
    | 'done'
    | 'completed'
  >(),
  managerSlackChannelId: text('manager_slack_channel_id'),
  managerDiscordChannelId: text('manager_discord_channel_id'),
  defaultAutomationTarget: jsonb(
    'default_automation_target',
  ).$type<AutomationTarget>(),
  globalAgentInstructions: text('global_agent_instructions'),
  timeZone: text('time_zone'),
  timeZoneUpdatedAt: timestamp('time_zone_updated_at'),
  authorshipInstructions: text('authorship_instructions'),
  compiledAuthorshipRules: jsonb('compiled_authorship_rules')
    .$type<unknown[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  compiledAuthorshipIssues: jsonb('compiled_authorship_issues')
    .$type<unknown[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  compiledAuthorshipAt: timestamp('compiled_authorship_at'),
  styleGuidance: text('style_guidance'),
  slackSummonEmoji: text('slack_summon_emoji'),
  slackAckEmoji: text('slack_ack_emoji').notNull().default('eyes'),
  slackCompletionEmoji: text('slack_completion_emoji')
    .notNull()
    .default('white_check_mark'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const releaseAnnouncementDeliveries = pgTable(
  'release_announcement_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    previousVersion: text('previous_version').notNull(),
    installedVersion: text('installed_version').notNull(),
    provider: text('provider')
      .$type<'slack' | 'teams' | 'telegram' | 'discord' | 'email'>()
      .notNull(),
    destinationKey: text('destination_key').notNull(),
    channelId: text('channel_id').notNull(),
    serviceUrl: text('service_url'),
    recipientUserId: text('recipient_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    emailIdentityId: text('email_identity_id'),
    status: text('status')
      .$type<'pending' | 'delivered' | 'skipped'>()
      .notNull()
      .default('pending'),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    providerMessageId: text('provider_message_id'),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex(
      'release_announcement_deliveries_version_destination_unique',
    ).on(table.installedVersion, table.destinationKey),
    index('release_announcement_deliveries_due_idx').on(
      table.status,
      table.nextAttemptAt,
      table.leaseExpiresAt,
    ),
    check(
      'release_announcement_deliveries_status_check',
      sql`${table.status} in ('pending', 'delivered', 'skipped')`,
    ),
    check(
      'release_announcement_deliveries_provider_check',
      sql`${table.provider} in ('slack', 'teams', 'telegram', 'discord', 'email')`,
    ),
  ],
);

export const licenseUsageObservations = pgTable(
  'license_usage_observations',
  {
    id: text('id').notNull().primaryKey(),
    observedAt: timestamp('observed_at').notNull(),
    activeUsers: integer('active_users').notNull(),
    deliveredAt: timestamp('delivered_at'),
    attempts: integer('attempts').notNull().default(0),
    lastAttemptedAt: timestamp('last_attempted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('license_usage_observations_pending_idx').on(
      table.deliveredAt,
      table.observedAt,
    ),
  ],
);

export const invites = pgTable(
  'invites',
  {
    id: uuid('id').notNull().primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull(),
    label: text('label'),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    role: text('role').notNull().default('member').$type<UserRole>(),
    maxUses: integer('max_uses').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('invites_token_hash_unique').on(table.tokenHash),
    index('invites_created_at_idx').on(table.createdAt),
  ],
);

export const authUsers = pgTable(
  'auth_users',
  {
    id: text('id').notNull().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull(),
    image: text('image'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_users_email_unique').on(table.email),
    index('auth_users_created_at_idx').on(table.createdAt),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: text('id').notNull().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_sessions_token_unique').on(table.token),
    index('auth_sessions_user_id_idx').on(table.userId),
  ],
);

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: text('id').notNull().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    idToken: text('id_token'),
    password: text('password'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('auth_accounts_user_id_idx').on(table.userId),
    uniqueIndex('auth_accounts_provider_account_unique').on(
      table.providerId,
      table.accountId,
    ),
  ],
);

export const sourceControlUserMappings = pgTable(
  'source_control_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authAccountId: text('auth_account_id')
      .notNull()
      .references(() => authAccounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host').notNull(),
    externalAccountId: text('external_account_id').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('source_control_user_mappings_auth_account_unique').on(
      table.authAccountId,
    ),
    index('source_control_user_mappings_user_provider_host_idx').on(
      table.userId,
      table.sourceControlProvider,
      table.host,
    ),
    uniqueIndex('source_control_user_mappings_provider_identity_unique').on(
      table.sourceControlProvider,
      table.host,
      table.externalAccountId,
    ),
  ],
);

export const sourceControlUserMappingsRelations = relations(
  sourceControlUserMappings,
  ({ one }) => ({
    authAccount: one(authAccounts, {
      fields: [sourceControlUserMappings.authAccountId],
      references: [authAccounts.id],
    }),
    user: one(authUsers, {
      fields: [sourceControlUserMappings.userId],
      references: [authUsers.id],
    }),
  }),
);

export const microsoftAuthUserMappings = pgTable(
  'microsoft_auth_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authAccountId: text('auth_account_id')
      .notNull()
      .references(() => authAccounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    microsoftTenantId: text('microsoft_tenant_id').notNull(),
    microsoftAadObjectId: text('microsoft_aad_object_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('microsoft_auth_user_mappings_user_id_idx').on(table.userId),
    index('microsoft_auth_user_mappings_account_id_idx').on(table.accountId),
    index('microsoft_auth_user_mappings_auth_account_idx').on(
      table.authAccountId,
    ),
    uniqueIndex('microsoft_auth_user_mappings_aad_object_unique').on(
      table.microsoftTenantId,
      table.microsoftAadObjectId,
    ),
  ],
);

export const microsoftAuthUserMappingsRelations = relations(
  microsoftAuthUserMappings,
  ({ one }) => ({
    authAccount: one(authAccounts, {
      fields: [microsoftAuthUserMappings.authAccountId],
      references: [authAccounts.id],
    }),
    authUser: one(authUsers, {
      fields: [microsoftAuthUserMappings.userId],
      references: [authUsers.id],
    }),
  }),
);

export const authVerifications = pgTable(
  'auth_verifications',
  {
    id: text('id').notNull().primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('auth_verifications_identifier_idx').on(table.identifier)],
);

export const workItems = pgTable(
  'work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull().$type<WorkItemKind>(),
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    selectedByUserId: text('selected_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    sourceWorkItemId: uuid('source_work_item_id').references(
      (): AnyPgColumn => workItems.id,
      { onDelete: 'set null' },
    ),
    title: text('title').notNull(),
    brief: text('brief'),
    executionPrompt: text('execution_prompt'),
    investigationContext: text('investigation_context'),
    category: text('category').$type<SuggestionCategory | null>(),
    priority: text('priority').$type<SuggestionPriority | null>(),
    actionKind: text('action_kind'),
    disposition: text(
      'disposition',
    ).$type<AutomationWorkItemDisposition | null>(),
    sortOrder: integer('sort_order').notNull(),
    repositoryIds: jsonb('repository_ids')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    targetRepositoryFullName: text('target_repository_full_name'),
    targetEnvironmentId: uuid('target_environment_id').references(
      () => environments.id,
      {
        onDelete: 'set null',
      },
    ),
    workspaceReadiness: text(
      'workspace_readiness',
    ).$type<WorkspaceReadiness | null>(),
    readinessMessage: text('readiness_message'),
    fingerprint: text('fingerprint'),
    status: text('status').notNull().default('open').$type<WorkItemStatus>(),
    launchClaimedAt: timestamp('launch_claimed_at'),
    launchedTaskId: text('launched_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    launchedAt: timestamp('launched_at'),
    failedAt: timestamp('failed_at'),
    launchError: text('launch_error'),
    dismissedAt: timestamp('dismissed_at'),
    resultAcceptedAt: timestamp('result_accepted_at'),
    resultIgnoredAt: timestamp('result_ignored_at'),
    resultAutomationName: text('result_automation_name'),
    resultPriority: text('result_priority').$type<AutomationResultPriority>(),
    resultUserId: text('result_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resultVisibility:
      text('result_visibility').$type<AutomationResultVisibility>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('work_items_source_task_idx').on(table.sourceTaskId),
    index('work_items_kind_status_idx').on(table.kind, table.status),
    index('work_items_automation_key_fingerprint_idx').on(
      table.automationKey,
      table.fingerprint,
    ),
    index('work_items_fingerprint_idx').on(table.fingerprint),
    index('work_items_launched_task_id_idx').on(table.launchedTaskId),
    uniqueIndex('work_items_source_task_kind_sort_order_unique').on(
      table.sourceTaskId,
      table.kind,
      table.sortOrder,
    ),
  ],
);

export const workItemsRelations = relations(workItems, ({ one, many }) => ({
  automation: one(automations, {
    fields: [workItems.automationKey],
    references: [automations.key],
  }),
  sourceTask: one(tasks, {
    fields: [workItems.sourceTaskId],
    references: [tasks.id],
    relationName: 'workItemSourceTask',
  }),
  launchedTask: one(tasks, {
    fields: [workItems.launchedTaskId],
    references: [tasks.id],
    relationName: 'workItemLaunchedTask',
  }),
  selectedByUser: one(users, {
    fields: [workItems.selectedByUserId],
    references: [users.id],
  }),
  targetEnvironment: one(environments, {
    fields: [workItems.targetEnvironmentId],
    references: [environments.id],
  }),
  sourceWorkItem: one(workItems, {
    fields: [workItems.sourceWorkItemId],
    references: [workItems.id],
    relationName: 'workItemSourceWorkItem',
  }),
  derivedWorkItems: many(workItems, {
    relationName: 'workItemSourceWorkItem',
  }),
  trackedMessages: many(trackedMessages),
}));

export const tasks = pgTable(
  'tasks',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => generateTaskId()),

    workflow: text('workflow').notNull().$type<TaskWorkflow>(),
    surface: text('surface').notNull().$type<TaskSurface>(),
    trigger: text('trigger').notNull().$type<TaskTrigger>(),
    visibility: text('visibility')
      .notNull()
      .default('visible')
      .$type<TaskVisibility>(),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    state: text('state').notNull().default('active').$type<TaskState>(),

    initiatorKind: text('initiator_kind').notNull().$type<TaskInitiatorKind>(),
    initiatorUserId: text('initiator_user_id').references(() => users.id),
    initiatorAutomation: text('initiator_automation')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key),
    actorExternalId: text('actor_external_id'),
    actorDisplayName: text('actor_display_name'),

    commitAuthorKind: text('commit_author_kind').$type<CommitAuthorKind>(),
    commitAuthorUserId: text('commit_author_user_id').references(
      () => users.id,
    ),
    commitAuthorLogin: text('commit_author_login'),
    commitAuthorExternalId: text('commit_author_external_id'),
    prAssigneeLogin: text('pr_assignee_login'),

    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    linearSessionId: text('linear_session_id'),
    linearIssueId: text('linear_issue_id'),
    linearOrganizationId: text('linear_organization_id'),

    harness: text('harness')
      .notNull()
      .default('opencode-server')
      .$type<CodingHarness>(),

    harnessSessionId: text('harness_session_id'),

    inferenceRequestLimit: integer('inference_request_limit')
      .notNull()
      .default(1000),
    inferenceRequests: integer('inference_requests').notNull().default(0),
    safetyStoppedAt: timestamp('safety_stopped_at'),
    safetyStopReason: text('safety_stop_reason'),

    modelProvider: text('model_provider').notNull(),
    title: text('title').notNull(),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    mode: text('mode'),
    model: text('model').notNull(),
    prompt: text('prompt'),
    draftPrompt: text('draft_prompt'),
    requestedWorkKind: text('requested_work_kind')
      .notNull()
      .default('unknown')
      .$type<RequestedWorkKind>(),
    requestedWorkKindSource: text('requested_work_kind_source')
      .notNull()
      .default('system_default')
      .$type<RequestedWorkKindSource>(),
    requestedWorkKindConfidence: real('requested_work_kind_confidence'),
    harnessInstructions: text('harness_instructions'),
    computeDurationMs: bigint('compute_duration_ms', {
      mode: 'number',
    })
      .notNull()
      .default(0),
    timestamp: integer('timestamp').notNull(),
    activityAt: bigint('activity_at', { mode: 'number' }).notNull(),
    repositoryUrl: text('repository_url'),
    repositoryName: text('repository_name'),
    defaultBranch: text('default_branch'),
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('tasks_initiator_user_id_idx').on(table.initiatorUserId),
    index('tasks_initiator_automation_idx').on(table.initiatorAutomation),
    index('tasks_workflow_idx').on(table.workflow),
    index('tasks_visibility_activity_at_idx').using(
      'btree',
      table.visibility,
      table.activityAt.desc(),
    ),
    index('tasks_harness_session_id_idx').on(table.harnessSessionId),
    index('tasks_timestamp_idx').on(table.timestamp),
    index('tasks_deployment_activity_at_idx').using(
      'btree',
      table.activityAt.desc(),
      table.id.desc(),
    ),
    index('tasks_created_at_idx').on(table.createdAt),
    check(
      'tasks_initiator_shape_check',
      sql`(${table.initiatorKind} = 'user' AND ${table.initiatorAutomation} IS NULL AND (${table.initiatorUserId} IS NOT NULL OR ${table.actorExternalId} IS NOT NULL)) OR (${table.initiatorKind} = 'automation' AND ${table.initiatorAutomation} IS NOT NULL AND ${table.initiatorUserId} IS NULL)`,
    ),
    check(
      'tasks_workflow_check',
      sql`${table.workflow} in ('standard', 'pr_review', 'pr_conflict_resolve', 'scan', 'mcp_recommendations', 'setup_onboarding', 'env_snapshot', 'eval')`,
    ),
    check(
      'tasks_surface_check',
      sql`${table.surface} in ('web', 'api', 'slack', 'teams', 'telegram', 'discord', 'agentmail', 'linear', 'github', 'gitlab', 'gitea', 'ado', 'bitbucket', 'system')`,
    ),
    check(
      'tasks_trigger_check',
      sql`${table.trigger} in ('message', 'webhook', 'schedule', 'manual')`,
    ),
    check(
      'tasks_visibility_check',
      sql`${table.visibility} in ('visible', 'hidden')`,
    ),
    check(
      'tasks_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'tasks_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL)`,
    ),
    check(
      'tasks_state_check',
      sql`${table.state} in ('active', 'completed', 'failed', 'canceled')`,
    ),
    check('tasks_harness_check', sql`${table.harness} in ('opencode-server')`),
    check(
      'tasks_requested_work_kind_check',
      sql`${table.requestedWorkKind} in ('question', 'plan', 'implement', 'unknown')`,
    ),
    check(
      'tasks_requested_work_kind_source_check',
      sql`${table.requestedWorkKindSource} in ('explicit_bootstrap', 'task_tool', 'llm_classifier', 'inherited', 'system_default')`,
    ),
    check(
      'tasks_commit_author_kind_check',
      sql`${table.commitAuthorKind} IS NULL OR ${table.commitAuthorKind} in ('roomote', 'user', 'external')`,
    ),
  ],
);

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  initiatorUser: one(users, {
    fields: [tasks.initiatorUserId],
    references: [users.id],
    relationName: 'taskInitiatorUser',
  }),
  commitAuthorUser: one(users, {
    fields: [tasks.commitAuthorUserId],
    references: [users.id],
    relationName: 'taskCommitAuthorUser',
  }),
  taskPins: many(taskPins),
  sessionTasks: many(sessionTasks),
  runs: many(taskRuns),
  inferenceUsageEvents: many(llmUsageEvents),
  workItemsAsSource: many(workItems, {
    relationName: 'workItemSourceTask',
  }),
  workItemsAsLaunched: many(workItems, {
    relationName: 'workItemLaunchedTask',
  }),
  artifacts: many(taskArtifacts),
  messages: many(taskMessages),
  slackReplyDetails: many(taskSlackReplyDetails),
  platformIssueReports: many(taskPlatformIssueReports),
  initiatorAutomationRow: one(automations, {
    fields: [tasks.initiatorAutomation],
    references: [automations.key],
  }),
}));

export const taskPins = pgTable(
  'task_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_pins_deployment_user_task_unique').on(
      table.userId,
      table.taskId,
    ),
    index('task_pins_deployment_user_updated_at_idx').on(
      table.userId,
      table.updatedAt,
    ),
    index('task_pins_task_id_idx').on(table.taskId),
  ],
);

export const taskPinsRelations = relations(taskPins, ({ one }) => ({
  task: one(tasks, {
    fields: [taskPins.taskId],
    references: [tasks.id],
  }),
  user: one(users, {
    fields: [taskPins.userId],
    references: [users.id],
  }),
}));

export const taskArtifacts = pgTable(
  'task_artifacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    artifactType: text('artifact_type')
      .notNull()
      .default(DEFAULT_TASK_ARTIFACT_TYPE),
    contentType: text('content_type').notNull(),
    path: text('path').notNull(),
    version: integer('version').notNull().default(0),
    size: bigint('size', { mode: 'number' }).notNull(),
    uploaded: boolean('uploaded').notNull().default(false),
    uploadUrlExpiresAt: timestamp('upload_url_expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_artifacts_task_id_idx').on(table.taskId),
    index('task_artifacts_session_id_idx').on(table.sessionId),
    index('task_artifacts_run_id_idx').on(table.runId),
    index('task_artifacts_uploaded_idx').on(table.uploaded),
    index('task_artifacts_created_at_idx').on(table.createdAt),
    index('task_artifacts_path_idx').on(table.taskId, table.path),
    unique('task_artifacts_task_id_path_version_unique').on(
      table.taskId,
      table.path,
      table.version,
    ),
    uniqueIndex('task_artifacts_session_id_path_version_unique')
      .on(table.sessionId, table.path, table.version)
      .where(sql`${table.sessionId} IS NOT NULL`),
    check(
      'task_artifacts_owner_shape_check',
      sql`(${table.taskId} IS NOT NULL) <> (${table.sessionId} IS NOT NULL)`,
    ),
  ],
);

export const taskArtifactsRelations = relations(taskArtifacts, ({ one }) => ({
  task: one(tasks, {
    fields: [taskArtifacts.taskId],
    references: [tasks.id],
  }),
  run: one(taskRuns, {
    fields: [taskArtifacts.runId],
    references: [taskRuns.id],
  }),
  session: one(sessions, {
    fields: [taskArtifacts.sessionId],
    references: [sessions.id],
  }),
}));

export const taskPullRequests = pgTable(
  'task_pull_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),

    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    host: text('host'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    prUrl: text('pr_url').notNull(),
    prNumber: integer('pr_number'),
    prTitle: text('pr_title'),
    repository: text('repository'),
    prSha: text('pr_sha'),
    prBaseRef: text('pr_base_ref'),
    prBaseSha: text('pr_base_sha'),
    githubReactionId: bigint('github_reaction_id', { mode: 'number' }),
    githubCheckRunId: bigint('github_check_run_id', { mode: 'number' }),
    githubReviewCommentId: bigint('github_review_comment_id', {
      mode: 'number',
    }),
    createdByRoomote: boolean('created_by_roomote').notNull().default(false),
    autoReadyBlocked: boolean('auto_ready_blocked').notNull().default(false),

    status: text('status').$type<import('@roomote/types').PullRequestStatus>(),
    mergedAt: timestamp('merged_at'),
    mergeabilityStatus: text('mergeability_status')
      .notNull()
      .default('unknown')
      .$type<'unknown' | 'clean' | 'conflicting'>(),
    conflictDetectedAt: timestamp('conflict_detected_at'),
    conflictNotificationClaimedAt: timestamp(
      'conflict_notification_claimed_at',
    ),
    conflictNotifiedAt: timestamp('conflict_notified_at'),

    autoHandleFeedbackByUserId: text(
      'auto_handle_feedback_by_user_id',
    ).references(() => users.id),

    detectedAt: timestamp('detected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_pull_requests_task_id_idx').on(table.taskId),
    index('task_pull_requests_repository_id_idx').on(table.repositoryId),
    index('task_pull_requests_provider_repository_pr_number_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
    index('task_pull_requests_mergeability_lookup_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.status,
      table.createdByRoomote,
      table.prBaseRef,
    ),

    unique('task_pull_requests_task_pr_unique').on(table.taskId, table.prUrl),

    check(
      'task_pull_requests_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
  ],
);

export const prReviewEvents = pgTable(
  'pr_review_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventKey: text('event_key').notNull(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    prUrl: text('pr_url'),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
    batchKind: text('batch_kind').notNull().$type<'human' | 'roomote'>(),
    batchId: text('batch_id'),
    reviewHeadSha: text('review_head_sha'),
    sealedAt: timestamp('sealed_at'),
    superseded: boolean('superseded').notNull().default(false),
    availableAt: timestamp('available_at').notNull(),
    observedAt: timestamp('observed_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_events_source_unique').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.eventKey,
    ),
    index('pr_review_events_pr_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
    check(
      'pr_review_events_batch_kind_check',
      sql`${table.batchKind} in ('human', 'roomote')`,
    ),
  ],
);

export const prReviewCycles = pgTable(
  'pr_review_cycles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    reviewHeadSha: text('review_head_sha').notNull(),
    cycleId: text('cycle_id').notNull(),
    startedAt: timestamp('started_at').notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    uniqueIndex('pr_review_cycles_source_unique').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.reviewHeadSha,
      table.cycleId,
    ),
  ],
);

export const prReviewEventDeliveries = pgTable(
  'pr_review_event_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => prReviewEvents.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'delivered' | 'suppressed'>(),
    dueAt: timestamp('due_at').notNull(),
    deferrals: integer('deferrals').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_event_deliveries_event_task_unique').on(
      table.eventId,
      table.taskId,
    ),
    index('pr_review_event_deliveries_due_idx').on(
      table.status,
      table.dueAt,
      table.leaseExpiresAt,
    ),
    check(
      'pr_review_event_deliveries_status_check',
      sql`${table.status} in ('pending', 'processing', 'delivered', 'suppressed')`,
    ),
  ],
);

export const prReviewNotificationUnits = pgTable(
  'pr_review_notification_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    repositoryIdentityKey: text('repository_identity_key').notNull(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    prUrl: text('pr_url').notNull(),
    headSha: text('head_sha'),
    headIdentityKey: text('head_identity_key').notNull(),
    episodeKind: text('episode_kind')
      .notNull()
      .$type<'roomote_cycle' | 'human' | 'automated' | 'ci'>(),
    episodeId: text('episode_id').notNull(),
    dueAt: timestamp('due_at').notNull(),
    firstObservedAt: timestamp('first_observed_at').notNull(),
    lastObservedAt: timestamp('last_observed_at').notNull(),
    sealedAt: timestamp('sealed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_notification_units_identity_unique').on(
      table.sourceControlProvider,
      table.repositoryIdentityKey,
      table.prNumber,
      table.headIdentityKey,
      table.episodeKind,
      table.episodeId,
    ),
    index('pr_review_notification_units_open_head_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.headSha,
      table.sealedAt,
    ),
    check(
      'pr_review_notification_units_episode_kind_check',
      sql`${table.episodeKind} in ('roomote_cycle', 'human', 'automated', 'ci')`,
    ),
  ],
);

export const prReviewNotificationUnitEvents = pgTable(
  'pr_review_notification_unit_events',
  {
    unitId: uuid('unit_id')
      .notNull()
      .references(() => prReviewNotificationUnits.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => prReviewEvents.id, { onDelete: 'cascade' }),
    attachedAt: timestamp('attached_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'pr_review_notification_unit_events_pk',
      columns: [table.unitId, table.eventId],
    }),
    uniqueIndex('pr_review_notification_unit_events_event_unique').on(
      table.eventId,
    ),
  ],
);

export const prReviewNotificationDeliveries = pgTable(
  'pr_review_notification_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notificationUnitId: uuid('notification_unit_id')
      .notNull()
      .references(() => prReviewNotificationUnits.id, {
        onDelete: 'cascade',
      }),
    destinationKind: text('destination_kind')
      .notNull()
      .$type<'fast_conversation' | 'task'>(),
    destinationKey: text('destination_key').notNull(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<
        | 'pending'
        | 'claimed'
        | 'prepared'
        | 'prompt_posting'
        | 'awaiting_user_action'
        | 'auto_dispatch_pending'
        | 'completed'
        | 'suppressed'
        | 'dismissed'
      >(),
    dueAt: timestamp('due_at').notNull(),
    deferrals: integer('deferrals').notNull().default(0),
    attempt: integer('attempt').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    routeProvider: text('route_provider').$type<
      'slack' | 'teams' | 'telegram' | 'discord'
    >(),
    routeWorkspaceId: text('route_workspace_id'),
    routeChannelId: text('route_channel_id'),
    routeThreadId: text('route_thread_id'),
    followUpPrompt: text('follow_up_prompt'),
    targetTaskId: text('target_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    actingUserId: text('acting_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    providerMessageId: text('provider_message_id'),
    actionClaimedAt: timestamp('action_claimed_at'),
    dispatchKey: text('dispatch_key').notNull(),
    dispatchedRunId: integer('dispatched_run_id'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_notification_deliveries_destination_unique').on(
      table.notificationUnitId,
      table.destinationKind,
      table.destinationKey,
    ),
    uniqueIndex('pr_review_notification_deliveries_dispatch_key_unique').on(
      table.dispatchKey,
    ),
    index('pr_review_notification_deliveries_due_idx').on(
      table.status,
      table.dueAt,
      table.leaseExpiresAt,
    ),
    index('pr_review_notification_deliveries_destination_idx').on(
      table.destinationKind,
      table.destinationKey,
    ),
    check(
      'pr_review_notification_deliveries_destination_kind_check',
      sql`${table.destinationKind} in ('fast_conversation', 'task')`,
    ),
    check(
      'pr_review_notification_deliveries_status_check',
      sql`${table.status} in ('pending', 'claimed', 'prepared', 'prompt_posting', 'awaiting_user_action', 'auto_dispatch_pending', 'completed', 'suppressed', 'dismissed')`,
    ),
  ],
);

export const prReviewAutoPreferences = pgTable(
  'pr_review_auto_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    repositoryIdentityKey: text('repository_identity_key').notNull(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    enabledByUserId: text('enabled_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    enabledAt: timestamp('enabled_at').notNull().defaultNow(),
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    sourceDestinationKey: text('source_destination_key'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_auto_preferences_identity_unique').on(
      table.sourceControlProvider,
      table.repositoryIdentityKey,
      table.prNumber,
    ),
    index('pr_review_auto_preferences_repository_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
  ],
);

export const taskPullRequestsRelations = relations(
  taskPullRequests,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskPullRequests.taskId],
      references: [tasks.id],
    }),
    repository: one(repositories, {
      fields: [taskPullRequests.repositoryId],
      references: [repositories.id],
    }),
  }),
);

export const taskRuns = pgTable(
  'task_runs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('fresh').$type<RunKind>(),
    sourceRunId: integer('source_run_id').references(
      (): AnyPgColumn => taskRuns.id,
    ),
    actingUserId: text('acting_user_id').references(() => users.id),
    payloadKind: text('payload_kind').notNull().$type<TaskPayloadKind>(),
    harness: text('harness')
      .notNull()
      .default('opencode-server')
      .$type<CodingHarness>(),

    status: text('status').notNull().default('pending').$type<RunStatus>(),
    queueScope: text('queue_scope'),
    taskPhase: text('task_phase'),
    payload: jsonb('payload').notNull().$type<TaskPayload>(),
    fastAgentSessionId: uuid('fast_agent_session_id').generatedAlwaysAs(
      sql`((payload ->> 'fastAgentSessionId')::uuid)`,
    ),
    prompt: text('prompt'),
    log: text('log'),
    artifacts: jsonb('artifacts'),
    result: jsonb('result'),
    error: text('error'),
    errorCode: text('error_code').$type<TaskRunErrorCode>(),
    machineId: text('machine_id'),
    sandboxCmdId: text('sandbox_cmd_id'),
    machineDomain: text('machine_domain'),
    machineDomains: jsonb('machine_domains').$type<Record<string, string>>(),
    initialPaths: jsonb('initial_paths').$type<Record<string, string>>(),
    primaryPortName: text('primary_port_name'),
    sandboxServerUrl: text('sandbox_server_url'),
    proxyPorts: jsonb('proxy_ports').$type<Record<string, number>>(),
    workerReleaseTag: text('worker_release_tag'),
    workerVersion: text('worker_version'),
    workerCommit: text('worker_commit'),

    vendor: text('vendor').$type<ComputeProvider>(),
    port: integer('port'),
    configuredVcpus: integer('configured_vcpus'),
    configuredCpuCores: real('configured_cpu_cores'),
    configuredMemoryMiB: integer('configured_memory_mib'),

    snapshotId: text('snapshot_id'),
    snapshotRequestedAt: timestamp('snapshot_requested_at'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotFailedAt: timestamp('snapshot_failed_at'),
    keepaliveMs: integer('keepalive_ms'),
    sleepAt: timestamp('sleep_at'),
    sleepRequestedAt: timestamp('sleep_requested_at'),
    workerHeartbeatAt: timestamp('worker_heartbeat_at'),
    sourceSnapshotId: text('source_snapshot_id'),

    authBypassValue: text('auth_bypass_value'),
    authBypassHeaderName: text('auth_bypass_header_name'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    dequeuedAt: timestamp('dequeued_at'),
    provisionStartedAt: timestamp('provision_started_at'),
    provisionReadyAt: timestamp('provision_ready_at'),
    startedAt: timestamp('started_at'),
    setupCompletedAt: timestamp('setup_completed_at'),
    environmentSetupState: text(
      'environment_setup_state',
    ).$type<EnvironmentSetupState>(),
    environmentSetupCompletedAt: timestamp('environment_setup_completed_at'),
    harnessStartedAt: timestamp('harness_started_at'),
    runtimeTaskStartedAt: timestamp('runtime_task_started_at'),
    firstAssistantOutputAt: timestamp('first_assistant_output_at'),
    completedAt: timestamp('completed_at'),
    cancelRequestedAt: timestamp('cancel_requested_at'),
    canceledAt: timestamp('canceled_at'),
    launchMode: text('launch_mode').$type<ComputeProviderLaunchMode>(),
  },
  (table) => [
    index('task_runs_task_id_idx').on(table.taskId),
    index('task_runs_fast_agent_session_id_idx').on(table.fastAgentSessionId),
    index('task_runs_queue_scope_idx').on(table.queueScope),
    index('task_runs_acting_user_id_idx').on(table.actingUserId),
    index('task_runs_snapshot_id_idx').on(table.snapshotId),
    index('task_runs_sleep_at_idx').on(table.sleepAt),
    index('task_runs_worker_heartbeat_at_idx').on(table.workerHeartbeatAt),
    index('task_runs_sleep_check_due_v2_idx')
      .using('btree', table.sleepAt, table.createdAt, table.vendor)
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.sleepAt} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    index('task_runs_sleep_check_stale_worker_v2_idx')
      .using('btree', table.workerHeartbeatAt, table.createdAt, table.vendor)
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.workerHeartbeatAt} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    index('task_runs_sleep_check_active_v2_idx')
      .using('btree', table.vendor, table.createdAt.desc())
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    index('task_runs_sleep_check_finished_completed_idx')
      .using('btree', table.completedAt)
      .where(
        sql`${table.status} IN ('failed', 'canceled', 'completed') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure') AND ${table.completedAt} IS NOT NULL`,
      ),
    index('task_runs_sleep_check_finished_canceled_idx')
      .using('btree', table.canceledAt)
      .where(
        sql`${table.status} IN ('failed', 'canceled', 'completed') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure') AND ${table.completedAt} IS NULL AND ${table.canceledAt} IS NOT NULL`,
      ),
    index('task_runs_source_snapshot_id_idx').on(table.sourceSnapshotId),
    index('task_runs_source_run_id_idx').on(table.sourceRunId),
    uniqueIndex('task_runs_discord_source_event_unique')
      .on(sql`(${table.payload}->>'communicationSourceEventId')`)
      .where(
        sql`${table.payload}->>'communicationProvider' = 'discord' AND ${table.payload}->>'communicationSourceEventId' IS NOT NULL AND ${table.canceledAt} IS NULL`,
      ),
    uniqueIndex('task_runs_launch_idempotency_key_unique')
      .on(sql`(${table.payload}->>'launchIdempotencyKey')`)
      .where(
        sql`${table.payload}->>'launchIdempotencyKey' IS NOT NULL AND ${table.canceledAt} IS NULL`,
      ),
    index('task_runs_canceled_launch_idempotency_key_idx')
      .on(sql`(${table.payload}->>'launchIdempotencyKey')`)
      .where(
        sql`${table.payload}->>'launchIdempotencyKey' IS NOT NULL AND ${table.canceledAt} IS NOT NULL`,
      ),
    index('task_runs_first_assistant_output_at_idx').on(
      table.firstAssistantOutputAt,
    ),
    check('task_runs_kind_check', sql`${table.kind} in ('fresh', 'resume')`),
    check(
      'task_runs_harness_check',
      sql`${table.harness} in ('opencode-server')`,
    ),
  ],
);

export const taskRunEvents = pgTable(
  'task_run_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    source: text('source').notNull().$type<RunEventSource>(),
    eventType: text('event_type').notNull().$type<RunEventType>(),
    message: text('message'),
    details: jsonb('details').notNull().default({}).$type<RunEventDetails>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_run_events_run_id_created_at_idx').on(
      table.runId,
      table.createdAt,
    ),
    index('task_run_events_task_id_created_at_idx').on(
      table.taskId,
      table.createdAt,
    ),
    index('task_run_events_created_at_idx').on(table.createdAt),
    index('task_run_events_source_created_at_idx').on(
      table.source,
      table.createdAt,
    ),
  ],
);

export const taskStartParallelCounts = pgTable(
  'task_start_parallel_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    payloadKind: text('payload_kind').$type<TaskPayloadKind>(),
    parallelCount: integer('parallel_count').notNull(),
    activityWindowSeconds: integer('activity_window_seconds').notNull(),
    startedAt: timestamp('started_at').notNull(),
    endedAt: timestamp('ended_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_start_parallel_counts_run_id_unique').on(table.runId),
    index('task_start_parallel_counts_task_id_started_at_idx').on(
      table.taskId,
      table.startedAt,
    ),
    index('task_start_parallel_counts_started_at_idx').on(table.startedAt),
  ],
);

export const taskStartParallelCountsRelations = relations(
  taskStartParallelCounts,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskStartParallelCounts.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [taskStartParallelCounts.runId],
      references: [taskRuns.id],
    }),
  }),
);

export const taskMessages = pgTable(
  'task_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull().$type<TaskMessageEventType>(),
    role: text('role').$type<TaskMessageRole>(),
    protocol: text('protocol').notNull().$type<TaskMessageProtocol>(),
    contentBlocks: jsonb('content_blocks')
      .$type<TaskMessageContentBlock[]>()
      .notNull()
      .default([]),
    metadata: jsonb('metadata').$type<TaskMessageMetadata>(),
    payload: jsonb('payload').notNull().$type<TaskMessagePayload>(),
    source: text('source'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_messages_task_id_ts_idx').on(table.taskId, table.ts),
    index('task_messages_run_id_idx').on(table.runId),
    index('task_messages_created_at_idx').on(table.createdAt),
    unique('task_messages_task_protocol_ts_event_type_unique').on(
      table.taskId,
      table.protocol,
      table.ts,
      table.eventType,
    ),
  ],
);

export const taskMessagesRelations = relations(taskMessages, ({ one }) => ({
  run: one(taskRuns, {
    fields: [taskMessages.runId],
    references: [taskRuns.id],
  }),
  task: one(tasks, {
    fields: [taskMessages.taskId],
    references: [tasks.id],
  }),
}));

export const llmUsageEvents = pgTable(
  'task_inference_usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').notNull().default('opencode'),
    usageType: text('usage_type')
      .notNull()
      .default('inference')
      .$type<'inference' | 'embedding' | 'rerank' | 'other'>(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    eventKey: text('event_key'),
    harnessSessionId: text('harness_session_id'),
    messageId: text('message_id'),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    agent: text('agent'),
    inputTokens: bigint('input_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    reasoningTokens: bigint('reasoning_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    cacheReadTokens: bigint('cache_read_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    cacheWriteTokens: bigint('cache_write_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    totalTokens: bigint('total_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    contextTokens: bigint('context_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' })
      .notNull()
      .default(0),
    costSource: text('cost_source')
      .notNull()
      .$type<
        'opencode_message' | 'litellm_gateway' | 'provider_response' | 'missing'
      >(),
    pricingMetadata: jsonb('pricing_metadata')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    messageCreatedAt: timestamp('message_created_at'),
    messageCompletedAt: timestamp('message_completed_at'),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_inference_usage_events_session_message_unique').on(
      table.harnessSessionId,
      table.messageId,
    ),
    uniqueIndex('task_inference_usage_events_event_key_unique').on(
      table.eventKey,
    ),
    index('task_inference_usage_events_task_id_idx').on(table.taskId),
    index('task_inference_usage_events_run_id_idx').on(table.runId),
    index('task_inference_usage_events_user_id_idx').on(table.userId),
    index('task_inference_usage_events_environment_id_idx').on(
      table.environmentId,
    ),
    index('task_inference_usage_events_session_id_idx').on(table.sessionId),
    index('task_inference_usage_events_provider_model_idx').on(
      table.providerId,
      table.modelId,
    ),
    index('task_inference_usage_events_created_at_idx').on(table.createdAt),
  ],
);

export const llmUsageEventsRelations = relations(llmUsageEvents, ({ one }) => ({
  task: one(tasks, {
    fields: [llmUsageEvents.taskId],
    references: [tasks.id],
  }),
  run: one(taskRuns, {
    fields: [llmUsageEvents.runId],
    references: [taskRuns.id],
  }),
  user: one(users, {
    fields: [llmUsageEvents.userId],
    references: [users.id],
  }),
  environment: one(environments, {
    fields: [llmUsageEvents.environmentId],
    references: [environments.id],
  }),
  session: one(sessions, {
    fields: [llmUsageEvents.sessionId],
    references: [sessions.id],
  }),
}));

export const taskSlackReplyDetails = pgTable(
  'task_slack_reply_details',
  {
    detailId: uuid('detail_id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    summary: text('summary'),
    findings: jsonb('findings').$type<string[]>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_slack_reply_details_task_id_idx').on(table.taskId),
    uniqueIndex('task_slack_reply_details_deployment_task_detail_unique').on(
      table.taskId,
      table.detailId,
    ),
  ],
);

export const taskSlackReplyDetailsRelations = relations(
  taskSlackReplyDetails,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskSlackReplyDetails.taskId],
      references: [tasks.id],
    }),
  }),
);

export const taskPlatformIssueReports = pgTable(
  'task_platform_issue_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'cascade',
    }),
    taskMessageId: uuid('task_message_id').references(() => taskMessages.id, {
      onDelete: 'set null',
    }),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'cascade',
    }),
    fastConversationId: uuid('fast_conversation_id').references(
      () => fastAgentConversations.id,
      { onDelete: 'cascade' },
    ),
    fastEventId: text('fast_event_id'),
    reportedByUserId: text('reported_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    report: jsonb('report').notNull().$type<PlatformIssueReport>(),
    slackPostedAt: timestamp('slack_posted_at'),
    pingSubmittedAt: timestamp('ping_submitted_at'),
    pingSubmittedByUserId: text('ping_submitted_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_platform_issue_reports_created_at_idx').on(table.createdAt),
    index('task_platform_issue_reports_task_id_created_at_idx').on(
      table.taskId,
      table.createdAt,
    ),
    index('task_platform_issue_reports_run_id_created_at_idx').on(
      table.runId,
      table.createdAt,
    ),
    uniqueIndex('task_platform_issue_reports_task_message_id_unique').on(
      table.taskMessageId,
    ),
    uniqueIndex('task_platform_issue_reports_fast_event_unique').on(
      table.fastConversationId,
      table.fastEventId,
    ),
    check(
      'task_platform_issue_reports_source_check',
      sql`(${table.taskId} IS NOT NULL AND ${table.runId} IS NOT NULL AND ${table.sessionId} IS NULL AND ${table.fastConversationId} IS NULL AND ${table.fastEventId} IS NULL) OR (${table.taskId} IS NULL AND ${table.runId} IS NULL AND ${table.sessionId} IS NOT NULL AND ${table.fastConversationId} IS NOT NULL AND ${table.fastEventId} IS NOT NULL)`,
    ),
  ],
);

export const taskPlatformIssueReportsRelations = relations(
  taskPlatformIssueReports,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskPlatformIssueReports.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [taskPlatformIssueReports.runId],
      references: [taskRuns.id],
    }),
    taskMessage: one(taskMessages, {
      fields: [taskPlatformIssueReports.taskMessageId],
      references: [taskMessages.id],
    }),
    session: one(sessions, {
      fields: [taskPlatformIssueReports.sessionId],
      references: [sessions.id],
    }),
    fastConversation: one(fastAgentConversations, {
      fields: [taskPlatformIssueReports.fastConversationId],
      references: [fastAgentConversations.id],
    }),
    reportedByUser: one(users, {
      fields: [taskPlatformIssueReports.reportedByUserId],
      references: [users.id],
    }),
  }),
);

export const taskRunEventsRelations = relations(taskRunEvents, ({ one }) => ({
  run: one(taskRuns, {
    fields: [taskRunEvents.runId],
    references: [taskRuns.id],
  }),
  task: one(tasks, {
    fields: [taskRunEvents.taskId],
    references: [tasks.id],
  }),
}));

export const taskRunsRelations = relations(taskRuns, ({ one, many }) => ({
  actingUser: one(users, {
    fields: [taskRuns.actingUserId],
    references: [users.id],
  }),
  task: one(tasks, {
    fields: [taskRuns.taskId],
    references: [tasks.id],
  }),
  sourceRun: one(taskRuns, {
    fields: [taskRuns.sourceRunId],
    references: [taskRuns.id],
    relationName: 'taskRunSourceRun',
  }),
  events: many(taskRunEvents),
  messages: many(taskMessages),
  inferenceUsageEvents: many(llmUsageEvents),
  platformIssueReports: many(taskPlatformIssueReports),
}));

export const computeProviderUsage = pgTable(
  'compute_provider_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    providerUsageId: text('provider_usage_id').notNull(),
    authKind: text('auth_kind').notNull(),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    instanceId: text('instance_id'),
    launchMode: text('launch_mode').$type<ComputeProviderLaunchMode>(),
    lifecycleAction: text('lifecycle_action')
      .notNull()
      .$type<ComputeProviderUsageLifecycleAction>(),
    measurementSource: text('measurement_source')
      .notNull()
      .$type<ComputeProviderUsageMeasurementSource>(),
    configuredVcpus: integer('configured_vcpus'),
    configuredCpuCores: real('configured_cpu_cores'),
    configuredMemoryMiB: integer('configured_memory_mib'),
    wallClockDurationMs: bigint('wall_clock_duration_ms', {
      mode: 'number',
    }),
    activeCpuDurationMs: bigint('active_cpu_duration_ms', {
      mode: 'number',
    }),
    observedMemoryMibMilliseconds: bigint('observed_memory_mib_milliseconds', {
      mode: 'number',
    }),
    networkIngressBytes: bigint('network_ingress_bytes', {
      mode: 'number',
    }),
    networkEgressBytes: bigint('network_egress_bytes', {
      mode: 'number',
    }),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    startedAt: timestamp('started_at').notNull(),
    completedAt: timestamp('completed_at').notNull(),
  },
  (table) => [
    uniqueIndex('compute_provider_usage_provider_usage_id_unique').on(
      table.provider,
      table.providerUsageId,
    ),
    index('compute_provider_usage_run_id_idx').on(table.runId),
    index('compute_provider_usage_task_id_idx').on(table.taskId),
    index('compute_provider_usage_created_at_idx').on(table.createdAt),
  ],
);

export const computeProviderUsageSamples = pgTable(
  'compute_provider_usage_samples',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    providerUsageId: text('provider_usage_id').notNull(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    instanceId: text('instance_id'),
    sampledAt: timestamp('sampled_at').notNull(),
    cpuUsageNsTotal: bigint('cpu_usage_ns_total', {
      mode: 'number',
    }),
    memoryUsageBytes: bigint('memory_usage_bytes', {
      mode: 'number',
    }),
    memoryPeakUsageBytes: bigint('memory_peak_usage_bytes', {
      mode: 'number',
    }),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex(
      'compute_provider_usage_samples_provider_usage_sampled_at_unique',
    ).on(table.provider, table.providerUsageId, table.sampledAt),
    index('compute_provider_usage_samples_run_id_idx').on(table.runId),
    index('compute_provider_usage_samples_task_id_idx').on(table.taskId),
    index('compute_provider_usage_samples_created_at_idx').on(table.createdAt),
  ],
);

export const computeProviderUsageRelations = relations(
  computeProviderUsage,
  ({ one }) => ({
    run: one(taskRuns, {
      fields: [computeProviderUsage.runId],
      references: [taskRuns.id],
    }),
    task: one(tasks, {
      fields: [computeProviderUsage.taskId],
      references: [tasks.id],
    }),
  }),
);

export const githubPendingInstallations = pgTable(
  'github_pending_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    requestedByUserId: text('requested_by_user_id')
      .notNull()
      .references(() => users.id),
    appId: bigint('app_id', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_pending_installations_requested_by_user_id_idx').on(
      table.requestedByUserId,
    ),
  ],
);

export const githubPendingInstallationsRelations = relations(
  githubPendingInstallations,
  ({ one }) => ({
    user: one(users, {
      fields: [githubPendingInstallations.userId],
      references: [users.id],
    }),
    requestedByUser: one(users, {
      fields: [githubPendingInstallations.requestedByUserId],
      references: [users.id],
    }),
  }),
);

export const githubInstallations = pgTable(
  'github_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    installationId: bigint('installation_id', { mode: 'number' }).notNull(),
    appId: bigint('app_id', { mode: 'number' }).notNull(),
    accountLogin: text('account_login').notNull(),
    accountType: text('account_type').notNull(),
    permissions: jsonb('permissions').notNull(),
    installedByUserId: text('installed_by_user_id')
      .notNull()
      .references(() => users.id),
    membersCount: integer('members_count'),
    suspendedAt: timestamp('suspended_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_installations_account_login_idx').on(table.accountLogin),

    uniqueIndex('github_installations_deployment_installation_unique').on(
      table.installationId,
    ),
  ],
);

export const githubInstallationsRelations = relations(
  githubInstallations,
  ({ one, many }) => ({
    user: one(users, {
      fields: [githubInstallations.userId],
      references: [users.id],
    }),
    installedByUser: one(users, {
      fields: [githubInstallations.installedByUserId],
      references: [users.id],
    }),
    repositories: many(repositories),
  }),
);

export const setupQualificationBlocks = pgTable(
  'setup_qualification_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull().$type<SetupQualificationBlockReason>(),
    status: text('status')
      .notNull()
      .default('blocked')
      .$type<SetupQualificationBlockStatus>(),
    email: text('email'),
    emailDomain: text('email_domain'),
    githubAccountLogin: text('github_account_login'),
    githubAccountType: text('github_account_type'),
    firstBlockedAt: timestamp('first_blocked_at').notNull().defaultNow(),
    lastBlockedAt: timestamp('last_blocked_at').notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at'),
    liftedByAdminUserId: text('lifted_by_admin_user_id'),
    liftedByAdminEmail: text('lifted_by_admin_email'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('setup_qualification_blocks_deployment_user_reason_unique').on(
      table.userId,
      table.reason,
    ),
    index('setup_qualification_blocks_deployment_status_idx').on(table.status),
    index('setup_qualification_blocks_user_status_idx').on(
      table.userId,
      table.status,
    ),
  ],
);

export const setupQualificationBlocksRelations = relations(
  setupQualificationBlocks,
  ({ one }) => ({
    user: one(users, {
      fields: [setupQualificationBlocks.userId],
      references: [users.id],
    }),
  }),
);

export const githubUserMappings = pgTable(
  'github_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    githubLogin: text('github_login').notNull(),
    githubUserId: bigint('github_user_id', { mode: 'number' }).notNull(),
    accessToken: encryptedText('access_token'),
    refreshToken: encryptedText('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_user_mappings_github_login_idx').on(table.githubLogin),
    index('github_user_mappings_user_id_idx').on(table.userId),
    unique('github_user_mappings_unique').on(table.githubUserId),
  ],
);

export const githubUserMappingsRelations = relations(
  githubUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [githubUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const repositories = pgTable(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    installationId: uuid('installation_id').references(
      () => githubInstallations.id,
      { onDelete: 'cascade' },
    ),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }),
    externalRepoId: text('external_repo_id'),
    host: text('host'),
    name: text('name').notNull(),
    fullName: text('full_name').notNull(),
    description: text('description'),
    private: boolean('private').notNull().default(false),
    defaultBranch: text('default_branch').notNull().default('main'),
    cloneUrl: text('clone_url').notNull(),
    htmlUrl: text('html_url').notNull(),
    permissions: jsonb('permissions').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    linkedByUserId: text('linked_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('repositories_source_control_provider_idx').on(
      table.sourceControlProvider,
    ),
    index('repositories_installation_id_idx').on(table.installationId),
    index('repositories_full_name_idx').on(table.fullName),
    index('repositories_provider_host_full_name_idx').on(
      table.sourceControlProvider,
      table.host,
      table.fullName,
    ),
    index('repositories_deployment_active_installation_idx').on(
      table.isActive,
      table.installationId,
    ),

    uniqueIndex('repositories_deployment_github_repo_unique').on(
      table.githubRepoId,
    ),
    uniqueIndex('repositories_provider_host_external_repo_unique').on(
      table.sourceControlProvider,
      sql`coalesce(${table.host}, '')`,
      table.externalRepoId,
    ),
    uniqueIndex('repositories_provider_host_full_name_unique').on(
      table.sourceControlProvider,
      sql`coalesce(${table.host}, '')`,
      table.fullName,
    ),
    check(
      'repositories_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
    check(
      'repositories_github_shape_check',
      sql`${table.sourceControlProvider} != 'github' OR (${table.installationId} IS NOT NULL AND ${table.githubRepoId} IS NOT NULL)`,
    ),
    check(
      'repositories_gitlab_shape_check',
      sql`${table.sourceControlProvider} != 'gitlab' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_gitea_shape_check',
      sql`${table.sourceControlProvider} != 'gitea' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_ado_shape_check',
      sql`${table.sourceControlProvider} != 'ado' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_bitbucket_shape_check',
      sql`${table.sourceControlProvider} != 'bitbucket' OR ${table.externalRepoId} IS NOT NULL`,
    ),
  ],
);

export const repositoriesRelations = relations(repositories, ({ one }) => ({
  githubInstallation: one(githubInstallations, {
    fields: [repositories.installationId],
    references: [githubInstallations.id],
  }),
  user: one(users, {
    fields: [repositories.userId],
    references: [users.id],
  }),
  linkedByUser: one(users, {
    fields: [repositories.linkedByUserId],
    references: [users.id],
  }),
}));

export const repositoryAutomationSignals = pgTable(
  'repository_automation_signals',
  {
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    signalsVersion: integer('signals_version').notNull(),
    payload: jsonb('payload').$type<RepositoryAutomationSignals>().notNull(),
    collectedAt: timestamp('collected_at').notNull().defaultNow(),
    partial: boolean('partial').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryId, table.signalsVersion] }),
    index('repository_automation_signals_collected_idx').on(table.collectedAt),
  ],
);

export const pullRequestFacts = pgTable(
  'pull_request_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    repositoryFullName: text('repository_full_name').notNull(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    externalPullRequestId: bigint('external_pull_request_id', {
      mode: 'number',
    }).notNull(),
    prNumber: integer('pr_number').notNull(),
    title: text('title').notNull(),
    htmlUrl: text('html_url').notNull(),
    authorLogin: text('author_login'),
    state: text('state')
      .notNull()
      .$type<'open' | 'draft' | 'closed' | 'merged'>(),
    body: text('body'),
    labels: jsonb('labels').$type<string[]>(),
    changedFiles: jsonb('changed_files').$type<string[]>(),
    changedFileCount: integer('changed_file_count'),
    filesCapped: boolean('files_capped'),
    reviewsCapped: boolean('reviews_capped'),
    additions: integer('additions'),
    deletions: integer('deletions'),
    reviews: jsonb('reviews').$type<
      Array<{
        login: string | null;
        state:
          | 'approved'
          | 'changes_requested'
          | 'commented'
          | 'dismissed'
          | 'pending';
      }>
    >(),
    enrichedAt: timestamp('enriched_at'),
    enrichedForUpdatedAt: timestamp('enriched_for_updated_at'),
    enrichmentFailedAt: timestamp('enrichment_failed_at'),
    createdAtRemote: timestamp('created_at_remote').notNull(),
    updatedAtRemote: timestamp('updated_at_remote').notNull(),
    closedAtRemote: timestamp('closed_at_remote'),
    mergedAtRemote: timestamp('merged_at_remote'),
    firstSeenAt: timestamp('first_seen_at').notNull().defaultNow(),
    syncedAt: timestamp('synced_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pull_request_facts_deployment_repo_pr_unique').on(
      table.repositoryId,
      table.prNumber,
    ),
    index('pull_request_facts_deployment_created_idx').on(
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_repo_created_idx').on(
      table.repositoryId,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_state_created_idx').on(
      table.state,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_author_created_idx').on(
      table.authorLogin,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_updated_idx').on(
      table.updatedAtRemote,
    ),
    check(
      'pull_request_facts_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
  ],
);

export const pullRequestFactsRelations = relations(
  pullRequestFacts,
  ({ one }) => ({
    repository: one(repositories, {
      fields: [pullRequestFacts.repositoryId],
      references: [repositories.id],
    }),
  }),
);

export const pullRequestSyncStates = pgTable(
  'pull_request_sync_states',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    lastIncrementalUpdatedAt: timestamp('last_incremental_updated_at'),
    backfillCompletedAt: timestamp('backfill_completed_at'),
    cooldownUntil: timestamp('cooldown_until'),
    lastSuccessfulSyncAt: timestamp('last_successful_sync_at'),
    lastAttemptedSyncAt: timestamp('last_attempted_sync_at'),
    lastErrorAt: timestamp('last_error_at'),
    lastErrorMessage: text('last_error_message'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pull_request_sync_states_repo_unique').on(table.repositoryId),
    index('pull_request_sync_states_deployment_updated_idx').on(
      table.lastSuccessfulSyncAt,
    ),
    index('pull_request_sync_states_cooldown_idx').on(table.cooldownUntil),
  ],
);

export const pullRequestSyncStatesRelations = relations(
  pullRequestSyncStates,
  ({ one }) => ({
    repository: one(repositories, {
      fields: [pullRequestSyncStates.repositoryId],
      references: [repositories.id],
    }),
  }),
);

export const slackInstallations = pgTable(
  'slack_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: text('team_id').notNull().unique(),
    teamName: text('team_name').notNull(),
    teamDomain: text('team_domain'),
    enterpriseId: text('enterprise_id'),
    enterpriseName: text('enterprise_name'),
    appId: text('app_id').notNull(),
    botUserId: text('bot_user_id').notNull(),
    botName: text('bot_name'),
    appName: text('app_name'),
    botAccessToken: text('bot_access_token').notNull(),
    userAccessToken: text('user_access_token'),
    scopes: jsonb('scopes').notNull(),
    tokenType: text('token_type').notNull().default('bot'),
    installedByUserId: text('installed_by_user_id')
      .notNull()
      .references(() => users.id),
    memberCountSnapshot: integer('member_count_snapshot'),
    memberCountSnapshotAt: timestamp('member_count_snapshot_at'),
    isActive: boolean('is_active').notNull().default(true),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_installations_bot_user_id_idx').on(table.botUserId),
    index('slack_installations_active_idx').on(table.isActive),
  ],
);

export const slackInstallationsRelations = relations(
  slackInstallations,
  ({ one, many }) => ({
    installedByUser: one(users, {
      fields: [slackInstallations.installedByUserId],
      references: [users.id],
    }),
    joinedChannels: many(slackInstallationChannels),
  }),
);

export const slackInstallationChannels = pgTable(
  'slack_installation_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackInstallationId: uuid('slack_installation_id')
      .notNull()
      .references(() => slackInstallations.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_installation_channels_installation_id_idx').on(
      table.slackInstallationId,
    ),
    unique('slack_installation_channels_unique').on(
      table.slackInstallationId,
      table.channelId,
    ),
  ],
);

export const slackInstallationChannelsRelations = relations(
  slackInstallationChannels,
  ({ one }) => ({
    slackInstallation: one(slackInstallations, {
      fields: [slackInstallationChannels.slackInstallationId],
      references: [slackInstallations.id],
    }),
  }),
);

export const slackUserMappings = pgTable(
  'slack_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_user_mappings_user_id_idx').on(table.userId),
    unique('slack_user_mappings_unique').on(
      table.slackUserId,
      table.slackTeamId,
    ),
  ],
);

export const slackUserMappingsRelations = relations(
  slackUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [slackUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const slackDirectoryUsers = pgTable(
  'slack_directory_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    realName: text('real_name'),
    title: text('title'),
    isDeleted: boolean('is_deleted').notNull().default(false),
    isBot: boolean('is_bot').notNull().default(false),
    isAppUser: boolean('is_app_user').notNull().default(false),
    profileUpdatedAt: timestamp('profile_updated_at'),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_directory_users_team_id_idx').on(table.slackTeamId),
    unique('slack_directory_users_unique').on(
      table.slackUserId,
      table.slackTeamId,
    ),
  ],
);

export const notionDirectoryUsers = pgTable(
  'notion_directory_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notionUserId: text('notion_user_id').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    isDeleted: boolean('is_deleted').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('notion_directory_users_unique').on(table.notionUserId)],
);

export const telegramUserMappings = pgTable(
  'telegram_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUsername: text('telegram_username'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('telegram_user_mappings_user_id_idx').on(table.userId),
    unique('telegram_user_mappings_unique').on(table.telegramUserId),
  ],
);

export const telegramUserMappingsRelations = relations(
  telegramUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [telegramUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const agentmailUserMappings = pgTable(
  'agentmail_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emailAddress: text('email_address').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source').notNull().$type<'verified_match' | 'link_code'>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('agentmail_user_mappings_user_id_idx').on(table.userId),
    unique('agentmail_user_mappings_unique').on(table.emailAddress),
    check(
      'agentmail_user_mappings_source_check',
      sql`${table.source} in ('verified_match', 'link_code')`,
    ),
  ],
);

export const agentmailUserMappingsRelations = relations(
  agentmailUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [agentmailUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const agentmailConversations = pgTable(
  'agentmail_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inboxId: text('inbox_id').notNull(),
    providerThreadId: text('provider_thread_id').notNull(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    outboundIdentityId: text('outbound_identity_id'),
    subject: text('subject'),
    latestInboundMessageId: text('latest_inbound_message_id'),
    latestInboundAt: timestamp('latest_inbound_at'),
    latestInboundSenderEmail: text('latest_inbound_sender_email'),
    latestInboundUserId: text('latest_inbound_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    latestOutboundMessageId: text('latest_outbound_message_id'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('agentmail_conversations_thread_idx').on(
      table.inboxId,
      table.providerThreadId,
    ),
    index('agentmail_conversations_owner_idx').on(table.ownerUserId),
    unique('agentmail_conversations_id_thread_unique').on(
      table.id,
      table.inboxId,
      table.providerThreadId,
    ),
  ],
);

export const agentmailConversationParticipants = pgTable(
  'agentmail_conversation_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    inboxId: text('inbox_id').notNull(),
    providerThreadId: text('provider_thread_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().$type<'owner' | 'participant'>(),
    source: text('source')
      .notNull()
      .$type<'initiator' | 'cc' | 'link_code' | 'outbound'>(),
    addedAt: timestamp('added_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_conversation_participants_conversation_user_unique').on(
      table.conversationId,
      table.userId,
    ),
    unique('agentmail_conversation_participants_thread_user_unique').on(
      table.inboxId,
      table.providerThreadId,
      table.userId,
    ),
    index('agentmail_conversation_participants_user_idx').on(table.userId),
    foreignKey({
      columns: [table.conversationId, table.inboxId, table.providerThreadId],
      foreignColumns: [
        agentmailConversations.id,
        agentmailConversations.inboxId,
        agentmailConversations.providerThreadId,
      ],
      name: 'agentmail_conversation_participants_conversation_fk',
    }).onDelete('cascade'),
    check(
      'agentmail_conversation_participants_role_check',
      sql`${table.role} in ('owner', 'participant')`,
    ),
    check(
      'agentmail_conversation_participants_source_check',
      sql`${table.source} in ('initiator', 'cc', 'link_code', 'outbound')`,
    ),
  ],
);

export const agentmailConversationParticipantsRelations = relations(
  agentmailConversationParticipants,
  ({ one }) => ({
    user: one(users, {
      fields: [agentmailConversationParticipants.userId],
      references: [users.id],
    }),
  }),
);

export const agentmailWebhookEvents = pgTable(
  'agentmail_webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: text('delivery_id').notNull(),
    eventId: text('event_id'),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    state: text('state')
      .notNull()
      .default('received')
      .$type<'received' | 'queued' | 'processing' | 'processed' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    receivedAt: timestamp('received_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_webhook_events_delivery_unique').on(table.deliveryId),
    index('agentmail_webhook_events_state_idx').on(
      table.state,
      table.receivedAt,
    ),
    check(
      'agentmail_webhook_events_state_check',
      sql`${table.state} in ('received', 'queued', 'processing', 'processed', 'failed')`,
    ),
  ],
);

export const agentmailInboundTurns = pgTable(
  'agentmail_inbound_turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentmailConversations.id, { onDelete: 'cascade' }),
    webhookEventId: uuid('webhook_event_id')
      .notNull()
      .references(() => agentmailWebhookEvents.id, { onDelete: 'cascade' }),
    providerMessageId: text('provider_message_id').notNull(),
    providerTimestamp: timestamp('provider_timestamp').notNull(),
    senderEmail: text('sender_email').notNull(),
    senderUserId: text('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bodyText: text('body_text').notNull().default(''),
    state: text('state')
      .notNull()
      .default('pending')
      .$type<'pending' | 'consumed' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    retryAt: timestamp('retry_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    consumedAt: timestamp('consumed_at'),
  },
  (table) => [
    unique('agentmail_inbound_turns_webhook_event_unique').on(
      table.webhookEventId,
    ),
    index('agentmail_inbound_turns_drain_idx').on(
      table.conversationId,
      table.state,
      table.providerTimestamp,
      table.providerMessageId,
    ),
    index('agentmail_inbound_turns_pending_idx')
      .on(table.createdAt)
      .where(sql`${table.state} = 'pending'`),
    check(
      'agentmail_inbound_turns_state_check',
      sql`${table.state} in ('pending', 'consumed', 'failed')`,
    ),
  ],
);

export const agentmailSuppressions = pgTable(
  'agentmail_suppressions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emailAddress: text('email_address').notNull(),
    reason: text('reason')
      .notNull()
      .$type<'bounce' | 'complaint' | 'unsubscribe'>(),
    details: text('details'),
    providerMessageId: text('provider_message_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_suppressions_email_unique').on(table.emailAddress),
    check(
      'agentmail_suppressions_reason_check',
      sql`${table.reason} in ('bounce', 'complaint', 'unsubscribe')`,
    ),
  ],
);

export const agentmailReplyVerificationProofs = pgTable(
  'agentmail_reply_verification_proofs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emailAddress: text('email_address').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_reply_verification_proofs_token_unique').on(
      table.tokenHash,
    ),
    index('agentmail_reply_verification_proofs_user_idx').on(
      table.userId,
      table.emailAddress,
    ),
  ],
);

export const discordInstallations = pgTable(
  'discord_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id').notNull(),
    guildName: text('guild_name'),
    applicationId: text('application_id').notNull(),
    botUserId: text('bot_user_id').notNull(),
    installedByUserId: text('installed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    defaultChannelId: text('default_channel_id'),
    defaultChannelName: text('default_channel_name'),
    defaultChannelType: integer('default_channel_type'),
    isActive: boolean('is_active').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at'),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('discord_installations_guild_id_unique').on(table.guildId),
    index('discord_installations_active_idx').on(table.isActive),
    index('discord_installations_default_channel_idx').on(
      table.defaultChannelId,
    ),
  ],
);

export const discordInstallationsRelations = relations(
  discordInstallations,
  ({ one, many }) => ({
    installedByUser: one(users, {
      fields: [discordInstallations.installedByUserId],
      references: [users.id],
    }),
    channels: many(discordInstallationChannels),
  }),
);

export const discordInstallationChannels = pgTable(
  'discord_installation_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordInstallationId: uuid('discord_installation_id')
      .notNull()
      .references(() => discordInstallations.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name'),
    channelType: integer('channel_type').notNull(),
    parentId: text('parent_id'),
    position: integer('position'),
    permissions: text('permissions'),
    isAvailable: boolean('is_available').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('discord_installation_channels_installation_id_idx').on(
      table.discordInstallationId,
    ),
    uniqueIndex('discord_installation_channels_unique').on(
      table.discordInstallationId,
      table.channelId,
    ),
  ],
);

export const discordInstallationChannelsRelations = relations(
  discordInstallationChannels,
  ({ one }) => ({
    installation: one(discordInstallations, {
      fields: [discordInstallationChannels.discordInstallationId],
      references: [discordInstallations.id],
    }),
  }),
);

export const discordUserMappings = pgTable(
  'discord_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordUserId: text('discord_user_id').notNull(),
    discordUsername: text('discord_username'),
    discordGlobalName: text('discord_global_name'),
    discordDmChannelId: text('discord_dm_channel_id'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('discord_user_mappings_user_id_idx').on(table.userId),
    uniqueIndex('discord_user_mappings_discord_user_id_unique').on(
      table.discordUserId,
    ),
  ],
);

export const discordUserMappingsRelations = relations(
  discordUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [discordUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const discordGatewaySessions = pgTable('discord_gateway_sessions', {
  id: text('id').notNull().primaryKey(),
  sessionId: text('session_id'),
  resumeGatewayUrl: text('resume_gateway_url'),
  sequence: bigint('sequence', { mode: 'number' }),
  shardCount: integer('shard_count'),
  lastConnectedAt: timestamp('last_connected_at'),
  lastHeartbeatAckAt: timestamp('last_heartbeat_ack_at'),
  disconnectedAt: timestamp('disconnected_at'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const teamsInstallations = pgTable(
  'teams_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    installationKey: text('installation_key').notNull().unique(),
    tenantId: text('tenant_id').notNull(),
    teamId: text('team_id'),
    teamName: text('team_name'),
    channelId: text('channel_id'),
    channelName: text('channel_name'),
    conversationId: text('conversation_id').notNull(),
    conversationType: text('conversation_type'),
    botAppId: text('bot_app_id').notNull(),
    botUserId: text('bot_user_id'),
    botName: text('bot_name'),
    serviceUrl: text('service_url'),
    isActive: boolean('is_active').notNull().default(true),
    lastActivityAt: timestamp('last_activity_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('teams_installations_tenant_id_idx').on(table.tenantId),
    index('teams_installations_team_id_idx').on(table.teamId),
    index('teams_installations_conversation_id_idx').on(table.conversationId),
    index('teams_installations_active_idx').on(table.isActive),
  ],
);

export const teamsUserMappings = pgTable(
  'teams_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamsUserId: text('teams_user_id').notNull(),
    teamsTenantId: text('teams_tenant_id').notNull(),
    teamsAadObjectId: text('teams_aad_object_id'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('teams_user_mappings_aad_object_idx').on(
      table.teamsAadObjectId,
      table.teamsTenantId,
    ),
    index('teams_user_mappings_user_id_idx').on(table.userId),
    unique('teams_user_mappings_unique').on(
      table.teamsUserId,
      table.teamsTenantId,
    ),
  ],
);

export const teamsUserMappingsRelations = relations(
  teamsUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [teamsUserMappings.userId],
      references: [users.id],
    }),
  }),
);

export const slackAuthTokens = pgTable(
  'slack_auth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull().unique(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    channel: text('channel').notNull(),
    threadTs: text('thread_ts').notNull(),
    messageTs: text('message_ts'),
    originalText: text('original_text').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('slack_auth_tokens_expires_at_idx').on(table.expiresAt)],
);

export const slackAuthTokensRelations = relations(slackAuthTokens, () => ({}));

export const fastAgentConversations = pgTable(
  'fast_agent_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    ownerAutomation: text('owner_automation').$type<BackgroundAutomationKey>(),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    surface: text('surface').notNull().$type<FastAgentSurface>(),
    workspaceId: text('workspace_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    currentReplyChannelId: text('current_reply_channel_id'),
    currentReplyThreadId: text('current_reply_thread_id'),
    currentReplyServiceUrl: text('current_reply_service_url'),
    replyTargetVerified: boolean('reply_target_verified')
      .notNull()
      .default(true),
    compatibilityMessages: jsonb('compatibility_messages')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<Record<string, unknown>[]>(),
    openCodeSessionId: text('opencode_session_id'),
    model: text('model'),
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    title: text('title'),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    legacyConversationIds: uuid('legacy_conversation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_conversations_identity_unique').on(
      table.surface,
      table.workspaceId,
      table.conversationId,
    ),
    index('fast_agent_conversations_user_idx').on(table.userId),
    index('fast_agent_conversations_owner_automation_idx').on(
      table.ownerAutomation,
    ),
    check(
      'fast_agent_conversations_owner_shape_check',
      sql`(
        (${table.userId} is not null and ${table.ownerAutomation} is null)
        or
        (${table.userId} is null and ${table.ownerAutomation} is not null)
      )`,
    ),
    check(
      'fast_agent_conversations_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'fast_agent_conversations_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL AND ${table.privateOwnerUserId} = ${table.userId})`,
    ),
    index('fast_agent_conversations_legacy_ids_idx').using(
      'gin',
      table.legacyConversationIds,
    ),
  ],
);

export const fastAgentPersonalizationSnapshots = pgTable(
  'fast_agent_personalization_snapshots',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: encryptedText('display_name'),
    instructions: encryptedText('instructions').notNull(),
    learnFromConversations: boolean('learn_from_conversations').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.userId] })],
);

export const fastAgentParentEvents = pgTable(
  'fast_agent_parent_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull().unique(),
    parent: jsonb('parent').notNull().$type<FastAgentParent>(),
    event: jsonb('event').notNull().$type<Record<string, unknown>>(),
    retryTaskStartRunId: integer('retry_task_start_run_id').references(
      () => taskRuns.id,
      { onDelete: 'set null' },
    ),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    discardedAt: timestamp('discarded_at'),
    admission: text('admission').$type<'inline'>(),
    claimedUntil: timestamp('claimed_until'),
    retryAt: timestamp('retry_at'),
    inferenceRetries: integer('inference_retries').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('fast_agent_parent_events_pending_idx').on(
      table.conversationId,
      table.deliveredAt,
      table.discardedAt,
      table.createdAt,
    ),
    index('fast_agent_parent_events_retry_run_idx').on(
      table.retryTaskStartRunId,
    ),
  ],
);

export const fastAgentMessages = pgTable(
  'fast_agent_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    eventId: text('event_id').notNull(),
    turnId: text('turn_id').notNull(),
    turnSeq: integer('turn_seq').notNull(),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull().$type<TaskMessageEventType>(),
    role: text('role').$type<TaskMessageRole>(),
    contentBlocks: jsonb('content_blocks')
      .$type<TaskMessageContentBlock[]>()
      .notNull()
      .default([]),
    metadata: jsonb('metadata').$type<TaskMessageMetadata>(),
    payload: jsonb('payload').notNull().$type<TaskMessagePayload>().default({}),
    source: text('source'),
    nativeSessionId: text('native_session_id'),
    nativeMessageId: text('native_message_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_messages_conversation_event_unique').on(
      table.conversationId,
      table.eventId,
    ),
    index('fast_agent_messages_conversation_order_idx').on(
      table.conversationId,
      table.ts,
      table.turnSeq,
    ),
    index('fast_agent_messages_visible_user_order_idx').on(
      table.conversationId,
      table.ts.desc(),
    ).where(sql`
        ${table.role} = 'user'
        AND (
          ${table.metadata} ->> 'visibleInTranscript' = 'true'
          OR (
            ${table.metadata} ->> 'visibleInTranscript' IS NULL
            AND ${table.eventType} <> 'roomote_runtime.user_prompt'
          )
        )
      `),
  ],
);

export const fastAgentProviderMessages = pgTable(
  'fast_agent_provider_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    provider: text('provider')
      .notNull()
      .$type<'discord' | 'slack' | 'teams' | 'telegram' | 'agentmail'>(),
    workspaceId: text('workspace_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadId: text('thread_id'),
    messageId: text('message_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_provider_messages_route_unique').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.messageId,
    ),
    index('fast_agent_provider_messages_conversation_idx').on(
      table.conversationId,
    ),
    index('fast_agent_provider_messages_thread_idx').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.threadId,
    ),
    check(
      'fast_agent_provider_messages_provider_v3_check',
      sql`${table.provider} in ('discord', 'slack', 'teams', 'telegram', 'agentmail')`,
    ),
  ],
);

export const sessionAttentionNotifications = pgTable(
  'session_attention_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull(),
    kind: text('kind').notNull().$type<'result_ready' | 'input_needed'>(),
    presentationKind: text('presentation_kind').$type<
      'response' | 'error' | 'input'
    >(),
    body: text('body'),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    outcome: text('outcome').$type<
      'delivered' | 'skipped_present' | 'failed'
    >(),
    deliveryChannel: text('delivery_channel').$type<
      'browser' | 'personal_provider'
    >(),
    browserPromptEligibleAt: timestamp('browser_prompt_eligible_at'),
    browserOfferedAt: timestamp('browser_offered_at'),
    browserOfferExpiresAt: timestamp('browser_offer_expires_at'),
    browserAcceptedAt: timestamp('browser_accepted_at'),
    browserOpenedAt: timestamp('browser_opened_at'),
    browserClientId: uuid('browser_client_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_attention_notifications_event_unique').on(
      table.sessionId,
      table.eventKey,
    ),
    index('session_attention_notifications_run_idx').on(table.runId),
    check(
      'session_attention_notifications_kind_check',
      sql`${table.kind} in ('result_ready', 'input_needed')`,
    ),
    check(
      'session_attention_notifications_outcome_check',
      sql`${table.outcome} IS NULL OR ${table.outcome} in ('delivered', 'skipped_present', 'failed')`,
    ),
    check(
      'session_attention_notifications_presentation_kind_check',
      sql`${table.presentationKind} IS NULL OR ${table.presentationKind} in ('response', 'error', 'input')`,
    ),
    check(
      'session_attention_notifications_delivery_channel_check',
      sql`${table.deliveryChannel} IS NULL OR ${table.deliveryChannel} in ('browser', 'personal_provider')`,
    ),
  ],
);

export const sessionAttentionNotificationMessages = pgTable(
  'session_attention_notification_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => sessionAttentionNotifications.id, {
        onDelete: 'cascade',
      }),
    provider: text('provider')
      .notNull()
      .$type<'discord' | 'slack' | 'teams' | 'telegram' | 'agentmail'>(),
    workspaceId: text('workspace_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadId: text('thread_id'),
    messageId: text('message_id').notNull(),
    fastMessageId: uuid('fast_message_id').references(
      () => fastAgentMessages.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_attention_notification_messages_route_unique').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.messageId,
    ),
    index('session_attention_notification_messages_thread_idx').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.threadId,
    ),
    check(
      'session_attention_notification_messages_provider_check',
      sql`${table.provider} in ('discord', 'slack', 'teams', 'telegram', 'agentmail')`,
    ),
  ],
);

export const fastAgentPrFeedbackDeliveries = pgTable(
  'fast_agent_pr_feedback_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    feedbackId: text('feedback_id').notNull(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_pr_feedback_deliveries_identity_unique').on(
      table.conversationId,
      table.feedbackId,
    ),
    index('fast_agent_pr_feedback_deliveries_task_idx').on(table.taskId),
  ],
);

export const fastAgentConversationsRelations = relations(
  fastAgentConversations,
  ({ one, many }) => ({
    user: one(users, {
      fields: [fastAgentConversations.userId],
      references: [users.id],
    }),
    messages: many(fastAgentMessages),
    parentEvents: many(fastAgentParentEvents),
    providerMessages: many(fastAgentProviderMessages),
    prFeedbackDeliveries: many(fastAgentPrFeedbackDeliveries),
    session: one(sessions),
  }),
);

export const sessionWakeups = pgTable(
  'session_wakeups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    promptSignature: text('prompt_signature').notNull(),
    schedule: jsonb('schedule').notNull().$type<SessionWakeupSchedule>(),
    reportPolicy: text('report_policy')
      .notNull()
      .$type<SessionWakeupReportPolicy>(),
    internal: boolean('internal').notNull().default(false),
    status: text('status')
      .notNull()
      .default('active')
      .$type<SessionWakeupStatus>(),
    runCount: integer('run_count').notNull().default(0),
    maxRuns: integer('max_runs'),
    until: timestamp('until'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    nextRunAt: timestamp('next_run_at'),
    lastFiredAt: timestamp('last_fired_at'),
    lastError: text('last_error'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_wakeups_due_idx').on(table.status, table.nextRunAt),
    index('session_wakeups_conversation_idx').on(
      table.conversationId,
      table.status,
    ),
    check(
      'session_wakeups_status_check',
      sql`${table.status} in ('active', 'completed', 'cancelled', 'failed')`,
    ),
    check(
      'session_wakeups_report_policy_check',
      sql`${table.reportPolicy} in ('always', 'only_when_notable')`,
    ),
  ],
);

export const sessionWakeupsRelations = relations(sessionWakeups, ({ one }) => ({
  conversation: one(fastAgentConversations, {
    fields: [sessionWakeups.conversationId],
    references: [fastAgentConversations.id],
  }),
  createdByUser: one(users, {
    fields: [sessionWakeups.createdByUserId],
    references: [users.id],
  }),
}));

export const fastAgentParentEventsRelations = relations(
  fastAgentParentEvents,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentParentEvents.conversationId],
      references: [fastAgentConversations.id],
    }),
    retryTaskStartRun: one(taskRuns, {
      fields: [fastAgentParentEvents.retryTaskStartRunId],
      references: [taskRuns.id],
    }),
  }),
);

export const fastAgentMessagesRelations = relations(
  fastAgentMessages,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentMessages.conversationId],
      references: [fastAgentConversations.id],
    }),
  }),
);

export const fastAgentProviderMessagesRelations = relations(
  fastAgentProviderMessages,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentProviderMessages.conversationId],
      references: [fastAgentConversations.id],
    }),
  }),
);

export const fastAgentPrFeedbackDeliveriesRelations = relations(
  fastAgentPrFeedbackDeliveries,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentPrFeedbackDeliveries.conversationId],
      references: [fastAgentConversations.id],
    }),
    task: one(tasks, {
      fields: [fastAgentPrFeedbackDeliveries.taskId],
      references: [tasks.id],
    }),
  }),
);

export const slackConversationMessages = pgTable(
  'slack_conversation_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectUserId: text('subject_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    slackTeamId: text('slack_team_id').notNull(),
    subjectSlackUserId: text('subject_slack_user_id').notNull(),
    senderUserId: text('sender_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    senderSlackUserId: text('sender_slack_user_id'),
    slackChannelId: text('slack_channel_id').notNull(),
    conversationKind: text('conversation_kind')
      .notNull()
      .$type<'dm' | 'thread'>(),
    threadTs: text('thread_ts'),
    messageTs: text('message_ts').notNull(),
    messageAt: timestamp('message_at').notNull(),
    direction: text('direction').notNull().$type<'inbound' | 'outbound'>(),
    authorKind: text('author_kind')
      .notNull()
      .$type<'roomote' | 'user' | 'admin' | 'system'>(),
    source: text('source').notNull(),
    text: text('text').notNull().default(''),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<Record<string, unknown>>(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_conversation_messages_deployment_user_message_at_idx').on(
      table.subjectUserId,
      table.messageAt,
    ),
    index('slack_conversation_messages_deployment_user_thread_idx').on(
      table.subjectUserId,
      table.slackChannelId,
      table.threadTs,
      table.messageAt,
    ),
    index('slack_conversation_messages_task_id_idx').on(table.taskId),
    index('slack_conversation_messages_run_id_idx').on(table.runId),
    uniqueIndex('slack_conversation_messages_team_channel_message_unique').on(
      table.slackTeamId,
      table.slackChannelId,
      table.messageTs,
    ),
  ],
);

export const slackConversationMessagesRelations = relations(
  slackConversationMessages,
  ({ one }) => ({
    subjectUser: one(users, {
      fields: [slackConversationMessages.subjectUserId],
      references: [users.id],
    }),
    senderUser: one(users, {
      fields: [slackConversationMessages.senderUserId],
      references: [users.id],
    }),
    task: one(tasks, {
      fields: [slackConversationMessages.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [slackConversationMessages.runId],
      references: [taskRuns.id],
    }),
  }),
);

export const slackFastIntegrationCalls = pgTable(
  'slack_fast_integration_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fastAgentConversationId: uuid('fast_agent_conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slackTeamId: text('slack_team_id').notNull(),
    slackChannel: text('slack_channel').notNull(),
    slackThreadTs: text('slack_thread_ts').notNull(),
    slackMessageTs: text('slack_message_ts').notNull(),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    arguments: jsonb('arguments').notNull().$type<Record<string, unknown>>(),
    status: text('status')
      .notNull()
      .$type<'executing' | 'succeeded' | 'failed'>(),
    resultPreview: text('result_preview'),
    error: text('error'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_fast_integration_calls_conversation_idx').on(
      table.fastAgentConversationId,
      table.createdAt,
    ),
    index('slack_fast_integration_calls_user_idx').on(
      table.userId,
      table.createdAt,
    ),
    index('slack_fast_integration_calls_status_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

export const linearPendingSelections = pgTable(
  'linear_pending_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: text('session_id').notNull().unique(),
    linearOrganizationId: text('linear_organization_id').notNull(),
    userId: text('user_id').references(() => users.id),
    step: text('step')
      .notNull()
      .default('awaiting_workspace')
      .$type<LinearPendingSelectionStep>(),
    payload: jsonb('payload').notNull(),
    selectedRepo: text('selected_repo'),
    workspaceOptions:
      jsonb('workspace_options').$type<
        Array<{ type: 'all' | 'environment'; id: string; name: string }>
      >(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('linear_pending_selections_expires_at_idx').on(table.expiresAt),
    index('linear_pending_selections_step_idx').on(table.step),
  ],
);

export const linearPendingSelectionsRelations = relations(
  linearPendingSelections,
  ({ one }) => ({
    user: one(users, {
      fields: [linearPendingSelections.userId],
      references: [users.id],
    }),
  }),
);

export const automations = pgTable('automations', {
  key: text('key').primaryKey().$type<BackgroundAutomationKey>(),
  enabled: boolean('enabled').notNull().default(false),
  internal: boolean('internal').notNull().default(false),
  webhookSecret: encryptedText('webhook_secret'),
  schedule: jsonb('schedule')
    .notNull()
    .default({})
    .$type<Record<string, unknown>>(),
  instructions: text('instructions'),
  settings: jsonb('settings')
    .notNull()
    .default({})
    .$type<Record<string, unknown>>(),
  targets: jsonb('targets')
    .notNull()
    .default(sql`'[]'::jsonb`)
    .$type<AutomationTarget[]>(),
  lastRunAt: timestamp('last_run_at'),
  lastSucceededAt: timestamp('last_succeeded_at'),
  lastFailedAt: timestamp('last_failed_at'),
  lastError: text('last_error'),
  scanCursor: jsonb('scan_cursor').$type<AutomationScanCursor | null>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const automationsRelations = relations(automations, ({ many }) => ({
  tasks: many(tasks),
  sessions: many(sessions),
  workItems: many(workItems),
  trackedMessages: many(trackedMessages),
}));

export type SessionOwnerKind = 'user' | 'automation' | 'system';
export type SessionSourceSurface = TaskSurface | FastAgentSurface;
export type { SessionManualStatus, SessionPrivacy, SessionStatus };
export type SessionTaskOrigin =
  | 'direct_launch'
  | 'fast_delegation'
  | 'backfill'
  | 'follow_up';
export type SessionParticipantRole = 'owner' | 'member';
export type SessionBackfillPhase =
  | 'fast_conversations'
  | 'fast_tasks'
  | 'tasks'
  | 'participants';
export type SessionStatusJudgmentSourceKind = 'fast_turn' | 'task_terminal';
export type SessionStatusJudgmentState =
  | 'awaiting_settlement'
  | 'pending'
  | 'processing'
  | 'applied'
  | 'ignored'
  | 'failed'
  | 'stale';

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    ownerKind: text('owner_kind').notNull().$type<SessionOwnerKind>(),
    ownerUserId: text('owner_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ownerAutomation: text('owner_automation')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    sourceSurface: text('source_surface')
      .notNull()
      .$type<SessionSourceSurface>(),
    sourceTrigger: text('source_trigger').notNull().$type<TaskTrigger>(),
    fastConversationId: uuid('fast_conversation_id').references(
      () => fastAgentConversations.id,
      { onDelete: 'set null' },
    ),
    visibility: text('visibility')
      .notNull()
      .default('visible')
      .$type<TaskVisibility>(),
    activityAt: bigint('activity_at', { mode: 'number' }).notNull(),
    cachedStatus: text('cached_status').$type<SessionStatus>(),
    manualStatus: text('manual_status').$type<SessionManualStatus>(),
    manualStatusSetAt: timestamp('manual_status_set_at'),
    autoToolApprovalsSuspendedAt: timestamp('auto_tool_approvals_suspended_at'),
    autoToolApprovalsEnabled: boolean('auto_tool_approvals_enabled')
      .notNull()
      .default(false),
    inactivityDueAt: timestamp('inactivity_due_at'),
    respondingUntil: timestamp('responding_until'),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('sessions_visibility_activity_at_idx').on(
      table.visibility,
      table.activityAt.desc(),
      table.id.desc(),
    ),
    index('sessions_inactivity_due_idx')
      .on(table.visibility, table.inactivityDueAt, table.id)
      .where(
        sql`${table.inactivityDueAt} IS NOT NULL AND ${table.manualStatus} IS NULL`,
      ),
    index('sessions_owner_user_id_idx').on(table.ownerUserId),
    uniqueIndex('sessions_fast_conversation_id_unique')
      .on(table.fastConversationId)
      .where(sql`${table.fastConversationId} IS NOT NULL`),
    check(
      'sessions_owner_shape_check',
      sql`(${table.ownerKind} = 'user' AND ${table.ownerAutomation} IS NULL) OR (${table.ownerKind} = 'automation' AND ${table.ownerUserId} IS NULL) OR (${table.ownerKind} = 'system' AND ${table.ownerUserId} IS NULL AND ${table.ownerAutomation} IS NULL)`,
    ),
    check(
      'sessions_owner_kind_check',
      sql`${table.ownerKind} in ('user', 'automation', 'system')`,
    ),
    check(
      'sessions_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'sessions_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL AND ${table.privateOwnerUserId} = ${table.ownerUserId})`,
    ),
    check(
      'sessions_source_surface_check',
      sql`${table.sourceSurface} in ('web', 'api', 'slack', 'teams', 'telegram', 'discord', 'agentmail', 'linear', 'github', 'gitlab', 'gitea', 'ado', 'bitbucket', 'system', 'automation')`,
    ),
    check(
      'sessions_source_trigger_check',
      sql`${table.sourceTrigger} in ('message', 'webhook', 'schedule', 'manual')`,
    ),
    check(
      'sessions_visibility_check',
      sql`${table.visibility} in ('visible', 'hidden')`,
    ),
    check(
      'sessions_cached_status_check',
      sql`${table.cachedStatus} IS NULL OR ${table.cachedStatus} in ('active', 'needs_input', 'blocked', 'ready')`,
    ),
    check(
      'sessions_manual_status_check',
      sql`${table.manualStatus} IS NULL OR ${table.manualStatus} in ('active', 'needs_input', 'blocked', 'ready', 'done')`,
    ),
  ],
);

export const serviceCredentials = pgTable(
  'service_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    visibility: text('visibility')
      .notNull()
      .default('owner')
      .$type<import('@roomote/types').ServiceCredentialVisibility>(),
    value: encryptedText('value'),
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('service_credentials_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const serviceCredentialApprovals = pgTable(
  'service_credential_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    visibility: text('visibility')
      .notNull()
      .default('owner')
      .$type<import('@roomote/types').ServiceCredentialVisibility>(),
    lifetimeHours: integer('lifetime_hours'),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('service_credential_approvals_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const serviceCredentialAudit = pgTable('service_credential_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  method: text('method').$type<
    'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  >(),
  destination: text('destination'),
  outcome: text('outcome')
    .notNull()
    .$type<'started' | 'succeeded' | 'denied' | 'failed'>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const integrationToolPolicies = pgTable(
  'integration_tool_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolPolicyMode>(),
    auto: boolean('auto').notNull().default(false),
    updatedByUserId: text('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_policies_tool_idx').on(
      table.integrationId,
      table.toolName,
    ),
  ],
);

export const integrationToolUserPolicies = pgTable(
  'integration_tool_user_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolPolicyMode>(),
    auto: boolean('auto').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_user_policies_tool_idx').on(
      table.userId,
      table.integrationId,
      table.toolName,
    ),
  ],
);

export const integrationToolApprovalRequests = pgTable(
  'integration_tool_approval_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    requesterUserId: text('requester_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    nativeRequestId: text('native_request_id').notNull(),
    argsFingerprint: text('args_fingerprint').notNull(),
    argsSummary: jsonb('args_summary').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<import('@roomote/types').IntegrationToolApprovalStatus>(),
    decidedByUserId: text('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at'),
    cancelReason: text('cancel_reason'),
    autoEvaluation:
      jsonb('auto_evaluation').$type<
        import('@roomote/types').IntegrationToolAutoEvaluation
      >(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('integration_tool_approvals_session_requester_idx').on(
      table.sessionId,
      table.requesterUserId,
      table.status,
    ),
    index('integration_tool_approvals_task_call_idx').on(
      table.taskId,
      table.argsFingerprint,
      table.status,
    ),
    uniqueIndex('integration_tool_approvals_pending_native_idx')
      .on(table.sessionId, table.nativeRequestId)
      .where(sql`status = 'pending'`),
  ],
);

export const integrationToolAutoEvaluations = pgTable(
  'integration_tool_auto_evaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    argsSummary: jsonb('args_summary').notNull(),
    evaluation: jsonb('evaluation')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolAutoEvaluation>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('integration_tool_auto_evaluations_created_at_idx').on(
      table.createdAt.desc(),
    ),
  ],
);

export const integrationToolSessionOverrides = pgTable(
  'integration_tool_session_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolSessionOverrideMode>(),
    setByUserId: text('set_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_session_overrides_tool_idx').on(
      table.sessionId,
      table.integrationId,
      table.toolName,
    ),
  ],
);

export const credentialEgressWorkloads = pgTable(
  'credential_egress_workloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskRunId: integer('task_run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    connectorIdentity: text('connector_identity').notNull(),
    generation: integer('generation').notNull().default(1),
    status: text('status')
      .notNull()
      .default('active')
      .$type<'active' | 'terminated'>(),
    expiresAt: timestamp('expires_at').notNull(),
    terminatedAt: timestamp('terminated_at'),
    terminationReason: text('termination_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credential_egress_workloads_active_run_unique')
      .on(table.taskRunId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('credential_egress_workloads_active_connector_unique')
      .on(table.connectorIdentity)
      .where(sql`${table.status} = 'active'`),
    index('credential_egress_workloads_session_idx').on(table.sessionId),
    check(
      'credential_egress_workloads_status_check',
      sql`${table.status} in ('active', 'terminated')`,
    ),
  ],
);

export const sessionGoals = pgTable(
  'session_goals',
  {
    sessionId: uuid('session_id')
      .primaryKey()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    objective: text('objective').notNull(),
    status: text('status').notNull().$type<SessionGoalStatus>(),
    maxContinuations: integer('max_continuations').notNull(),
    continuationsUsed: integer('continuations_used').notNull().default(0),
    blockedReason: text('blocked_reason'),
    completedAt: timestamp('completed_at'),
    lastContinuationId: text('last_continuation_id').notNull(),
    continuationIds: text('continuation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    generationIds: text('generation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    blockerCandidateReason: text('blocker_candidate_reason'),
    blockerCandidateCount: integer('blocker_candidate_count')
      .notNull()
      .default(0),
    blockerLastContinuationUsed: integer('blocker_last_continuation_used'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    endedAt: timestamp('ended_at'),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'session_goals_status_check',
      sql`${table.status} in ('active', 'complete', 'blocked', 'budget_limited', 'canceled')`,
    ),
    check(
      'session_goals_continuations_check',
      sql`${table.continuationsUsed} >= 0 AND ${table.maxContinuations} > 0`,
    ),
    check(
      'session_goals_blocker_candidate_count_check',
      sql`${table.blockerCandidateCount} >= 0`,
    ),
  ],
);

export const sessionStatusJudgments = pgTable(
  'session_status_judgments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    sourceEventId: text('source_event_id').notNull(),
    generation: integer('generation').notNull(),
    sourceKind: text('source_kind')
      .notNull()
      .$type<SessionStatusJudgmentSourceKind>(),
    state: text('state')
      .notNull()
      .default('pending')
      .$type<SessionStatusJudgmentState>(),
    outcome: text('outcome').$type<SessionStatusJudgmentOutcome>(),
    confidence: real('confidence'),
    probabilities: jsonb('probabilities').$type<Partial<
      Record<SessionStatusJudgmentOutcome, number>
    > | null>(),
    model: text('model'),
    attempts: integer('attempts').notNull().default(0),
    claimedAt: timestamp('claimed_at'),
    settledAt: timestamp('settled_at'),
    judgedAt: timestamp('judged_at'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_status_judgments_session_event_unique').on(
      table.sessionId,
      table.sourceEventId,
    ),
    uniqueIndex('session_status_judgments_session_generation_unique').on(
      table.sessionId,
      table.generation,
    ),
    index('session_status_judgments_pending_idx').on(
      table.state,
      table.createdAt,
    ),
    index('session_status_judgments_session_generation_idx').on(
      table.sessionId,
      table.generation.desc(),
    ),
    check(
      'session_status_judgments_source_kind_check',
      sql`${table.sourceKind} in ('fast_turn', 'task_terminal')`,
    ),
    check(
      'session_status_judgments_state_check',
      sql`${table.state} in ('awaiting_settlement', 'pending', 'processing', 'applied', 'ignored', 'failed', 'stale')`,
    ),
    check(
      'session_status_judgments_outcome_check',
      sql`${table.outcome} IS NULL OR ${table.outcome} in ('open', 'done', 'blocked', 'needs_input', 'unclear')`,
    ),
    check(
      'session_status_judgments_confidence_check',
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check(
      'session_status_judgments_attempts_check',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export type SessionDoneWebhookDeliveryStatus =
  | 'pending'
  | 'delivered'
  | 'failed'
  | 'skipped';

export const sessionDoneWebhookDeliveries = pgTable(
  'session_done_webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    judgmentId: uuid('judgment_id')
      .notNull()
      .references(() => sessionStatusJudgments.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<SessionDoneWebhookDeliveryStatus>(),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_done_webhook_deliveries_judgment_unique').on(
      table.judgmentId,
    ),
    index('session_done_webhook_deliveries_due_idx').on(
      table.status,
      table.nextAttemptAt,
      table.leaseExpiresAt,
    ),
    check(
      'session_done_webhook_deliveries_status_check',
      sql`${table.status} in ('pending', 'delivered', 'failed', 'skipped')`,
    ),
    check(
      'session_done_webhook_deliveries_attempts_check',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export const credentialEgressSubstitutes = pgTable(
  'credential_egress_substitutes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workloadId: uuid('workload_id')
      .notNull()
      .references(() => credentialEgressWorkloads.id, { onDelete: 'cascade' }),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => serviceCredentials.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    tokenHash: text('token_hash').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credential_egress_substitutes_token_hash_unique').on(
      table.tokenHash,
    ),
    uniqueIndex(
      'credential_egress_substitutes_workload_secret_generation_unique',
    ).on(table.workloadId, table.secretId, table.generation),
  ],
);

export const credentialEgressAudit = pgTable('credential_egress_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorizationId: uuid('authorization_id'),
  workloadId: uuid('workload_id'),
  sessionId: uuid('session_id'),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  phase: text('phase').notNull().$type<CredentialEgressPhase>(),
  method: text('method').$type<CredentialEgressMethod>(),
  destination: text('destination'),
  decision: text('decision').notNull().$type<'allowed' | 'denied'>(),
  reason: text('reason').$type<CredentialEgressDenialReason>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const credentialEgressRevocations = pgTable(
  'credential_egress_revocations',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind').notNull().$type<CredentialEgressRevocationKind>(),
    workloadId: uuid('workload_id'),
    secretRef: uuid('secret_ref'),
    generation: integer('generation'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
);

export const sessionTasks = pgTable(
  'session_tasks',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    attachedAt: timestamp('attached_at').notNull().defaultNow(),
    origin: text('origin').notNull().$type<SessionTaskOrigin>(),
  },
  (table) => [
    primaryKey({
      name: 'session_tasks_session_id_task_id_pk',
      columns: [table.sessionId, table.taskId],
    }),
    uniqueIndex('session_tasks_task_id_unique').on(table.taskId),
    index('session_tasks_session_attached_at_idx').on(
      table.sessionId,
      table.attachedAt.desc(),
    ),
    check(
      'session_tasks_origin_check',
      sql`${table.origin} in ('direct_launch', 'fast_delegation', 'backfill', 'follow_up')`,
    ),
  ],
);

export const sessionParticipants = pgTable(
  'session_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),
    role: text('role')
      .notNull()
      .default('member')
      .$type<SessionParticipantRole>(),
    lastReadEventAt: bigint('last_read_event_at', { mode: 'number' }),
    lastReadEventId: text('last_read_event_id'),
    lastNotifiedEventAt: bigint('last_notified_event_at', { mode: 'number' }),
    lastNotifiedEventId: text('last_notified_event_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_participants_session_user_unique').on(
      table.sessionId,
      table.userId,
    ),
    index('session_participants_user_id_idx').on(table.userId),
    check(
      'session_participants_role_check',
      sql`${table.role} in ('owner', 'member')`,
    ),
  ],
);

export const sessionPins = pgTable(
  'session_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_pins_user_session_unique').on(
      table.userId,
      table.sessionId,
    ),
    index('session_pins_user_updated_at_idx').on(table.userId, table.updatedAt),
    index('session_pins_session_id_idx').on(table.sessionId),
  ],
);

export const sessionBackfillState = pgTable(
  'session_backfill_state',
  {
    key: text('key').primaryKey(),
    phase: text('phase')
      .notNull()
      .default('fast_conversations')
      .$type<SessionBackfillPhase>(),
    cursorCreatedAt: timestamp('cursor_created_at'),
    cursorId: text('cursor_id'),
    completedAt: timestamp('completed_at'),
    lastRunAt: timestamp('last_run_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'session_backfill_state_phase_check',
      sql`${table.phase} in ('fast_conversations', 'fast_tasks', 'tasks', 'participants')`,
    ),
    check(
      'session_backfill_state_cursor_shape_check',
      sql`(${table.cursorCreatedAt} IS NULL) = (${table.cursorId} IS NULL)`,
    ),
  ],
);

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  ownerUser: one(users, {
    fields: [sessions.ownerUserId],
    references: [users.id],
    relationName: 'sessionOwnerUser',
  }),
  ownerAutomationRow: one(automations, {
    fields: [sessions.ownerAutomation],
    references: [automations.key],
  }),
  fastConversation: one(fastAgentConversations, {
    fields: [sessions.fastConversationId],
    references: [fastAgentConversations.id],
  }),
  tasks: many(sessionTasks),
  participants: many(sessionParticipants),
  pins: many(sessionPins),
  statusJudgments: many(sessionStatusJudgments),
  doneWebhookDeliveries: many(sessionDoneWebhookDeliveries),
  usageEvents: many(llmUsageEvents),
}));

export const sessionStatusJudgmentsRelations = relations(
  sessionStatusJudgments,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionStatusJudgments.sessionId],
      references: [sessions.id],
    }),
  }),
);

export const sessionDoneWebhookDeliveriesRelations = relations(
  sessionDoneWebhookDeliveries,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionDoneWebhookDeliveries.sessionId],
      references: [sessions.id],
    }),
    judgment: one(sessionStatusJudgments, {
      fields: [sessionDoneWebhookDeliveries.judgmentId],
      references: [sessionStatusJudgments.id],
    }),
  }),
);

export const sessionTasksRelations = relations(sessionTasks, ({ one }) => ({
  session: one(sessions, {
    fields: [sessionTasks.sessionId],
    references: [sessions.id],
  }),
  task: one(tasks, {
    fields: [sessionTasks.taskId],
    references: [tasks.id],
  }),
}));

export const sessionParticipantsRelations = relations(
  sessionParticipants,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionParticipants.sessionId],
      references: [sessions.id],
    }),
    user: one(users, {
      fields: [sessionParticipants.userId],
      references: [users.id],
    }),
  }),
);

export const sessionPinsRelations = relations(sessionPins, ({ one }) => ({
  session: one(sessions, {
    fields: [sessionPins.sessionId],
    references: [sessions.id],
  }),
  user: one(users, {
    fields: [sessionPins.userId],
    references: [users.id],
  }),
}));

export const customAutomations = pgTable(
  'custom_automations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    webhookSecret: encryptedText('webhook_secret'),
    launchCriteria: text('launch_criteria'),
    runWhen: jsonb('run_when').$type<CustomAutomationRunWhen | null>(),
    resultPriority: text('result_priority')
      .notNull()
      .default('normal')
      .$type<AutomationResultPriority>(),
    enabled: boolean('enabled').notNull().default(false),
    scheduleMode: text('schedule_mode').notNull().default('off'),
    cronExpression: text('cron_expression'),
    model: text('model'),
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    allRepositories: boolean('all_repositories').notNull().default(false),
    noRepositories: boolean('no_repositories').notNull().default(false),
    executionMode: text('execution_mode')
      .notNull()
      .default('sandbox_task')
      .$type<CustomAutomationExecutionMode>(),
    target: jsonb('target')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<OptionalAutomationTarget>(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastRunAt: timestamp('last_run_at'),
    lastSucceededAt: timestamp('last_succeeded_at'),
    lastFailedAt: timestamp('last_failed_at'),
    lastError: text('last_error'),
    lastLaunchedTaskId: text('last_launched_task_id').references(
      () => tasks.id,
      { onDelete: 'set null' },
    ),
    launchClaimedAt: timestamp('launch_claimed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('custom_automations_name_unique_idx').on(table.name),
    index('custom_automations_enabled_idx').on(table.enabled),
    index('custom_automations_environment_id_idx').on(table.environmentId),
  ],
);

export const automationResults = pgTable(
  'automation_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    customAutomationId: uuid('custom_automation_id').references(
      () => customAutomations.id,
      { onDelete: 'set null' },
    ),
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    sourceRunId: integer('source_run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    sourceSessionId: uuid('source_session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resultVisibility:
      text('result_visibility').$type<AutomationResultVisibility>(),
    automationName: text('automation_name').notNull(),
    content: text('content').notNull(),
    launchCriteriaSnapshot: jsonb(
      'launch_criteria_snapshot',
    ).$type<CustomAutomationLaunchCriteriaSnapshot | null>(),
    launchCriteriaAnswers: jsonb(
      'launch_criteria_answers',
    ).$type<CustomAutomationLaunchCriteriaAnswers | null>(),
    launchCriteriaOutcome: jsonb(
      'launch_criteria_outcome',
    ).$type<CustomAutomationLaunchCriteriaOutcomes | null>(),
    resultKind: text('result_kind')
      .notNull()
      .default('outcome')
      .$type<import('@roomote/types').AutomationResultKind>(),
    headline: text('headline'),
    decisionContext: text('decision_context'),
    selectedReferenceKeys: jsonb('selected_reference_keys')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<string[]>(),
    preparationStatus: text('preparation_status')
      .notNull()
      .default('pending')
      .$type<import('@roomote/types').AutomationResultPreparationStatus>(),
    preparationAttempts: integer('preparation_attempts').notNull().default(0),
    preparationVersion: integer('preparation_version').notNull().default(1),
    preparedAt: timestamp('prepared_at'),
    preparationErrorCode: text('preparation_error_code'),
    priority: text('priority')
      .notNull()
      .default('normal')
      .$type<AutomationResultPriority>(),
    dedupeKey: text('dedupe_key').notNull(),
    acceptedAt: timestamp('accepted_at'),
    acceptanceReason: text('acceptance_reason').$type<
      'manual' | 'pull_request_merged'
    >(),
    ignoredAt: timestamp('ignored_at'),
    supersededAt: timestamp('superseded_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('automation_results_dedupe_key_unique_idx').on(table.dedupeKey),
    index('automation_results_inbox_idx').on(table.priority, table.createdAt),
    index('automation_results_user_id_idx').on(table.userId),
    index('automation_results_source_task_id_idx').on(table.sourceTaskId),
    index('automation_results_source_run_id_idx').on(table.sourceRunId),
    index('automation_results_source_session_id_idx').on(table.sourceSessionId),
    index('automation_results_preparation_status_created_at_idx').on(
      table.preparationStatus,
      table.createdAt,
    ),
    check(
      'automation_results_result_kind_check',
      sql`${table.resultKind} in ('outcome', 'input_request')`,
    ),
    check(
      'automation_results_preparation_status_check',
      sql`${table.preparationStatus} in ('pending', 'ready', 'failed')`,
    ),
  ],
);

export const customAutomationsRelations = relations(
  customAutomations,
  ({ one }) => ({
    environment: one(environments, {
      fields: [customAutomations.environmentId],
      references: [environments.id],
    }),
    createdByUser: one(users, {
      fields: [customAutomations.createdByUserId],
      references: [users.id],
    }),
    lastLaunchedTask: one(tasks, {
      fields: [customAutomations.lastLaunchedTaskId],
      references: [tasks.id],
    }),
  }),
);

export type ManagerMcpSetupNotificationReason =
  | 'deployment_disabled'
  | 'deployment_auth_required';

export type SuggestionType =
  | 'setup_onboarding'
  | 'suggested_tasks'
  | 'sentry_triage'
  | 'dependabot_triage'
  | 'codeql_triage'
  | 'security_auditor'
  | 'code_quality_auditor'
  | 'ci_failure_triage'
  | 'setup_mcp_recommendation';

export const trackedMessages = pgTable(
  'tracked_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surface: text('surface').notNull().$type<TrackedMessageSurface>(),
    kind: text('kind').notNull().$type<TrackedMessageKind>(),
    dedupeKey: text('dedupe_key').notNull(),
    channelId: text('channel_id').notNull(),
    messageTs: text('message_ts'),
    threadTs: text('thread_ts'),
    workItemId: uuid('work_item_id').references(() => workItems.id, {
      onDelete: 'set null',
    }),
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    summaryText: text('summary_text').notNull().default(''),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<Record<string, unknown>>(),
    postedAt: timestamp('posted_at').notNull().defaultNow(),
    dismissedAt: timestamp('dismissed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tracked_messages_kind_dedupe_key_unique').on(
      table.kind,
      table.dedupeKey,
    ),
    index('tracked_messages_work_item_id_idx').on(table.workItemId),
    index('tracked_messages_channel_message_idx').on(
      table.channelId,
      table.messageTs,
    ),
    index('tracked_messages_automation_channel_posted_idx').on(
      table.automationKey,
      table.channelId,
      table.postedAt,
    ),
  ],
);

export const trackedMessagesRelations = relations(
  trackedMessages,
  ({ one }) => ({
    workItem: one(workItems, {
      fields: [trackedMessages.workItemId],
      references: [workItems.id],
    }),
    automation: one(automations, {
      fields: [trackedMessages.automationKey],
      references: [automations.key],
    }),
    createdByUser: one(users, {
      fields: [trackedMessages.createdByUserId],
      references: [users.id],
    }),
  }),
);

export const environmentVariables = pgTable(
  'environment_variables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    value: encryptedJson<string>('value').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    lastUpdatedByUserId: text('last_updated_by_user_id').references(
      () => users.id,
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_variables_user_id_idx').on(table.userId),
    uniqueIndex('environment_variables_name_unique').on(table.name),
  ],
);

export const environmentVariablesRelations = relations(
  environmentVariables,
  ({ one }) => ({
    user: one(users, {
      fields: [environmentVariables.userId],
      references: [users.id],
    }),
  }),
);

export const deploymentSecrets = pgTable(
  'deployment_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    value: encryptedJson<string>('value').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('deployment_secrets_name_unique').on(table.name)],
);

export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: text('delivery_id').notNull(),
    provider: text('provider').notNull(),
    event: text('event').notNull(),
    payload: jsonb('payload').notNull(),
    succeededAt: timestamp('succeeded_at'),
    failedAt: timestamp('failed_at'),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('webhooks_provider_delivery_id_unique').on(
      table.provider,
      table.deliveryId,
    ),
    index('webhooks_event_idx').on(table.event),
    index('webhooks_created_at_idx').on(table.createdAt),
    check(
      'webhooks_status_exclusive',
      sql`(
        (succeeded_at IS NOT NULL)::int +
        (failed_at IS NOT NULL)::int
      ) <= 1`,
    ),
  ],
);

export const environments = pgTable(
  'environments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    name: text('name').notNull(),
    description: text('description'),
    config: jsonb('config').notNull().$type<EnvironmentConfig>(),
    isEval: boolean('is_eval').notNull().default(false),
    declarativeSource: text('declarative_source'),

    isVerified: boolean('is_verified').notNull().default(false),
    verificationTaskId: text('verification_task_id'),
    verifiedAt: timestamp('verified_at'),
    verificationError: text('verification_error'),

    snapshotId: text('snapshot_id'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotExpiresAt: timestamp('snapshot_expires_at'),
    snapshotStatus: text('snapshot_status').$type<
      'pending' | 'ready' | 'expired' | 'failed'
    >(),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environments_user_id_idx').on(table.userId),
    index('environments_created_by_user_id_idx').on(table.createdByUserId),
    index('environments_snapshot_expires_at_idx').on(table.snapshotExpiresAt),
    uniqueIndex('environments_name_unique').on(table.name),
  ],
);

export const environmentConfigVersionSources = [
  'user',
  'agent',
  'api',
  'setup',
  'file',
] as const;

export type EnvironmentConfigVersionSource =
  (typeof environmentConfigVersionSources)[number];

export const environmentConfigVersions = pgTable(
  'environment_config_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    config: jsonb('config').notNull().$type<EnvironmentConfig>(),
    name: text('name').notNull(),
    description: text('description'),
    source: text('source').notNull().$type<EnvironmentConfigVersionSource>(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_config_versions_environment_id_idx').on(
      table.environmentId,
    ),
    uniqueIndex('environment_config_versions_environment_version_unique').on(
      table.environmentId,
      table.version,
    ),
  ],
);

export const environmentConfigVersionsRelations = relations(
  environmentConfigVersions,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentConfigVersions.environmentId],
      references: [environments.id],
    }),
    createdByUser: one(users, {
      fields: [environmentConfigVersions.createdByUserId],
      references: [users.id],
    }),
  }),
);

export const environmentSnapshots = pgTable(
  'environment_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    snapshotId: text('snapshot_id'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotExpiresAt: timestamp('snapshot_expires_at'),
    snapshotStatus: text('snapshot_status').$type<
      'pending' | 'ready' | 'expired' | 'failed'
    >(),
    workerVersion: text('worker_version'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_snapshots_environment_id_idx').on(table.environmentId),
    uniqueIndex('environment_snapshots_env_provider_unique')
      .on(table.environmentId, table.provider)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const environmentSnapshotsRelations = relations(
  environmentSnapshots,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentSnapshots.environmentId],
      references: [environments.id],
    }),
  }),
);

export const environmentsRelations = relations(
  environments,
  ({ one, many }) => ({
    user: one(users, {
      fields: [environments.userId],
      references: [users.id],
    }),
    createdByUser: one(users, {
      fields: [environments.createdByUserId],
      references: [users.id],
    }),
    configVersions: many(environmentConfigVersions),
    snapshots: many(environmentSnapshots),
    repositoryMappings: many(environmentRepositoryMappings),
    workItems: many(workItems),
  }),
);

export const environmentRepositoryMappings = pgTable(
  'environment_repository_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('env_repo_mappings_env_id_idx').on(table.environmentId),
    index('env_repo_mappings_repo_id_idx').on(table.repositoryId),
    unique('env_repo_mappings_unique').on(
      table.environmentId,
      table.repositoryId,
    ),
  ],
);

export const environmentRepositoryMappingsRelations = relations(
  environmentRepositoryMappings,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentRepositoryMappings.environmentId],
      references: [environments.id],
    }),
    repository: one(repositories, {
      fields: [environmentRepositoryMappings.repositoryId],
      references: [repositories.id],
    }),
  }),
);

export const sandboxOidcTargets = pgTable(
  'sandbox_oidc_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'cascade',
    }),
    computeProvider: text('compute_provider')
      .notNull()
      .$type<ComputeProvider>(),
    computeProviderId: text('compute_provider_id').notNull(),
    targetKind: text('target_kind').notNull().$type<'aws' | 'custom'>(),
    audience: text('audience').notNull(),
    tokenFile: text('token_file').notNull(),
    awsRoleArn: text('aws_role_arn'),
    awsRegion: text('aws_region'),
    refreshAt: timestamp('refresh_at').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('sandbox_oidc_targets_environment_id_idx').on(table.environmentId),
    index('sandbox_oidc_targets_run_id_idx').on(table.runId),
    index('sandbox_oidc_targets_refresh_at_idx').on(table.refreshAt),
    uniqueIndex('sandbox_oidc_targets_provider_target_file_unique').on(
      table.computeProvider,
      table.computeProviderId,
      table.tokenFile,
    ),
    check('sandbox_oidc_targets_owner_required', sql`run_id IS NOT NULL`),
  ],
);

export const sandboxOidcTargetsRelations = relations(
  sandboxOidcTargets,
  ({ one }) => ({
    environment: one(environments, {
      fields: [sandboxOidcTargets.environmentId],
      references: [environments.id],
    }),
    run: one(taskRuns, {
      fields: [sandboxOidcTargets.runId],
      references: [taskRuns.id],
    }),
  }),
);

export const userApiKeys = pgTable(
  'user_api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    apiKey: encryptedText('api_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('user_api_keys_user_id_idx').on(table.userId),
    uniqueIndex('user_api_keys_user_deployment_provider_unique').on(
      table.userId,
      table.provider,
    ),
  ],
);

export const userApiKeysRelations = relations(userApiKeys, ({ one }) => ({
  user: one(users, {
    fields: [userApiKeys.userId],
    references: [users.id],
  }),
}));

export const deploymentMcpEnablements = pgTable(
  'deployment_mcp_enablements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mcpId: text('mcp_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    enabledByUserId: text('enabled_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    disabledTools: text('disabled_tools').array(),
    toolAccessMode: text('tool_access_mode').$type<McpToolAccessMode>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('deployment_mcp_enablements_mcp_unique').on(table.mcpId)],
);

export const deploymentMcpEnablementsRelations = relations(
  deploymentMcpEnablements,
  ({ one }) => ({
    enabledByUser: one(users, {
      fields: [deploymentMcpEnablements.enabledByUserId],
      references: [users.id],
    }),
  }),
);

export const customMcpServers = pgTable(
  'custom_mcp_servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    url: text('url'),
    authType: text('auth_type')
      .notNull()
      .default('none')
      .$type<CustomMcpServerAuthType>(),
    headers: jsonb('headers').$type<Record<string, string>>(),
    stdio: jsonb('stdio').$type<CustomMcpServerStdioConfig>(),
    disabledTools: text('disabled_tools').array(),
    manualClientId: text('manual_client_id'),
    manualClientSecret: encryptedText('manual_client_secret'),
    oauthServerMetadata: jsonb(
      'oauth_server_metadata',
    ).$type<OAuthServerMetadata>(),
    oauthServerMetadataFetchedAt: timestamp('oauth_server_metadata_fetched_at'),
    oauthResourceIndicatorDisabled: boolean('oauth_resource_indicator_disabled')
      .notNull()
      .default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('custom_mcp_servers_name_unique').on(table.name)],
);

export const customMcpServersRelations = relations(
  customMcpServers,
  ({ one }) => ({
    createdByUser: one(users, {
      fields: [customMcpServers.createdByUserId],
      references: [users.id],
    }),
  }),
);

export const personalMcpServers = pgTable(
  'personal_mcp_servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    authType: text('auth_type')
      .notNull()
      .default('none')
      .$type<CustomMcpServerAuthType>(),
    headers: jsonb('headers').$type<Record<string, string>>(),
    disabledTools: text('disabled_tools').array(),
    manualClientId: text('manual_client_id'),
    manualClientSecret: encryptedText('manual_client_secret'),
    oauthServerMetadata: jsonb(
      'oauth_server_metadata',
    ).$type<OAuthServerMetadata>(),
    oauthServerMetadataFetchedAt: timestamp('oauth_server_metadata_fetched_at'),
    oauthResourceIndicatorDisabled: boolean('oauth_resource_indicator_disabled')
      .notNull()
      .default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('personal_mcp_servers_owner_name_unique').on(
      table.ownerUserId,
      table.name,
    ),
  ],
);

export const personalMcpServersRelations = relations(
  personalMcpServers,
  ({ one }) => ({
    owner: one(users, {
      fields: [personalMcpServers.ownerUserId],
      references: [users.id],
    }),
  }),
);

export const mcpConnections = pgTable(
  'mcp_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    mcpId: text('mcp_id').notNull(),
    connectionRole: text('connection_role')
      .notNull()
      .default('default')
      .$type<McpConnectionRole>(),
    authConfig: jsonb('auth_config').$type<McpConnectionAuthConfig>(),
    enabled: boolean('enabled').notNull().default(true),
    authStatus: text('auth_status').$type<
      'pending' | 'authenticated' | 'error'
    >(),
    accessToken: encryptedText('access_token'),
    refreshToken: encryptedText('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at'),
    scopes: jsonb('scopes').$type<string[]>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('mcp_connections_user_id_idx').on(table.userId),
    index('mcp_connections_role_idx').on(table.mcpId, table.connectionRole),
    unique('mcp_connections_user_mcp_id_unique')
      .on(table.userId, table.mcpId, table.connectionRole)
      .nullsNotDistinct(),
  ],
);

export const mcpConnectionsRelations = relations(mcpConnections, ({ one }) => ({
  user: one(users, {
    fields: [mcpConnections.userId],
    references: [users.id],
  }),
}));

export const oauthState = pgTable(
  'oauth_state',
  {
    id: text('id').primaryKey(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => mcpConnections.id, {
        onDelete: 'cascade',
      }),
    codeVerifier: encryptedText('code_verifier').notNull(),
    replayToken: text('replay_token'),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('oauth_state_connection_id_idx').on(table.connectionId),
    index('oauth_state_replay_token_idx').on(table.replayToken),
    index('oauth_state_expires_at_idx').on(table.expiresAt),
  ],
);

export const oauthStateRelations = relations(oauthState, ({ one }) => ({
  connection: one(mcpConnections, {
    fields: [oauthState.connectionId],
    references: [mcpConnections.id],
  }),
}));

export const mcpOauthReplays = pgTable(
  'mcp_oauth_replays',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull().unique(),
    connectionId: uuid('connection_id').references(() => mcpConnections.id, {
      onDelete: 'cascade',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    mcpId: text('mcp_id').notNull(),
    connectionRole: text('connection_role')
      .notNull()
      .default('default')
      .$type<McpConnectionRole>(),
    sessionId: text('session_id'),
    payload: jsonb('payload'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    redirectTo: text('redirect_to'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('mcp_oauth_replays_connection_id_idx').on(table.connectionId),
    index('mcp_oauth_replays_user_id_idx').on(table.userId),
    index('mcp_oauth_replays_expires_at_idx').on(table.expiresAt),
  ],
);

export const mcpOauthReplaysRelations = relations(
  mcpOauthReplays,
  ({ one }) => ({
    connection: one(mcpConnections, {
      fields: [mcpOauthReplays.connectionId],
      references: [mcpConnections.id],
    }),
    user: one(users, {
      fields: [mcpOauthReplays.userId],
      references: [users.id],
    }),
  }),
);

export const brainMemoryEvents = pgTable(
  'brain_memory_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    agentSummary: text('agent_summary'),
    revision: integer('revision').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('brain_memory_events_run_unique').on(table.runId),
    index('brain_memory_events_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

export const fastAgentMemoryEvents = pgTable(
  'fast_agent_memory_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    memory: text('memory').notNull(),
    revision: integer('revision').notNull().default(0),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('fast_agent_memory_events_conversation_unique').on(
      table.conversationId,
    ),
    index('fast_agent_memory_events_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

export const brainPageRetirements = pgTable(
  'brain_page_retirements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    revision: integer('revision').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('brain_page_retirements_slug_unique').on(table.slug),
    index('brain_page_retirements_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

export const brainSyncState = pgTable('brain_sync_state', {
  id: uuid('id').primaryKey().defaultRandom(),
  collectorId: text('collector_id').notNull().unique(),
  watermark: timestamp('watermark'),
  backfillCursor: text('backfill_cursor'),
  backfillCompletedAt: timestamp('backfill_completed_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const brainCollectorItems = pgTable(
  'brain_collector_items',
  {
    collectorId: text('collector_id').notNull(),
    itemId: text('item_id').notNull(),
    slug: text('slug').notNull(),
    lastSeenAt: timestamp('last_seen_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.collectorId, table.itemId],
      name: 'brain_collector_items_collector_item_pk',
    }),
    index('brain_collector_items_collector_seen_idx').on(
      table.collectorId,
      table.lastSeenAt,
    ),
  ],
);

export const brainMemoryEventsRelations = relations(
  brainMemoryEvents,
  ({ one }) => ({
    run: one(taskRuns, {
      fields: [brainMemoryEvents.runId],
      references: [taskRuns.id],
    }),
  }),
);

export const legacySessionSecrets = pgTable(
  'session_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    value: encryptedText('value'),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_secrets_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const legacySessionSecretApprovals = pgTable(
  'session_secret_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_secret_approvals_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const legacySessionSecretAudit = pgTable('session_secret_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  method: text('method').$type<'GET' | 'HEAD'>(),
  destination: text('destination'),
  outcome: text('outcome')
    .notNull()
    .$type<'started' | 'succeeded' | 'denied' | 'failed'>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const legacySessionEgressWorkloads = pgTable(
  'session_egress_workloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskRunId: integer('task_run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    connectorIdentity: text('connector_identity').notNull(),
    generation: integer('generation').notNull().default(1),
    status: text('status')
      .notNull()
      .default('active')
      .$type<'active' | 'terminated'>(),
    expiresAt: timestamp('expires_at').notNull(),
    terminatedAt: timestamp('terminated_at'),
    terminationReason: text('termination_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_egress_workloads_active_run_unique')
      .on(table.taskRunId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('session_egress_workloads_active_connector_unique')
      .on(table.connectorIdentity)
      .where(sql`${table.status} = 'active'`),
    index('session_egress_workloads_session_idx').on(table.sessionId),
    check(
      'session_egress_workloads_status_check',
      sql`${table.status} in ('active', 'terminated')`,
    ),
  ],
);

export const legacySessionEgressSubstitutes = pgTable(
  'session_egress_substitutes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workloadId: uuid('workload_id')
      .notNull()
      .references(() => legacySessionEgressWorkloads.id, {
        onDelete: 'cascade',
      }),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => legacySessionSecrets.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    tokenHash: text('token_hash').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_egress_substitutes_token_hash_unique').on(
      table.tokenHash,
    ),
    uniqueIndex(
      'session_egress_substitutes_workload_secret_generation_unique',
    ).on(table.workloadId, table.secretId, table.generation),
  ],
);

export const legacySessionEgressAudit = pgTable('session_egress_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorizationId: uuid('authorization_id'),
  workloadId: uuid('workload_id'),
  sessionId: uuid('session_id'),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  phase: text('phase').notNull().$type<CredentialEgressPhase>(),
  method: text('method').$type<CredentialEgressMethod>(),
  destination: text('destination'),
  decision: text('decision').notNull().$type<'allowed' | 'denied'>(),
  reason: text('reason').$type<CredentialEgressDenialReason>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const legacySessionEgressRevocations = pgTable(
  'session_egress_revocations',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind').notNull().$type<CredentialEgressRevocationKind>(),
    workloadId: uuid('workload_id'),
    secretRef: uuid('secret_ref'),
    generation: integer('generation'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
);
