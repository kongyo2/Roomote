import { z } from 'zod';

import {
  type ComputeProvider,
  computeProviders,
} from './compute-providers/compute-provider';
import type { BackgroundAutomationKey } from './background-agents';
import {
  communicationProviderSchema,
  isCommunicationProvider,
  type CommunicationProvider,
  queuedCommunicationMessageSchema,
} from './communication';
import { fastAgentParentSchema, taskReportConsumerSchema } from './fast-agent';
import { getSnapshotExpiryMs } from './compute-providers/snapshot-retention';
import { prActions } from './cloud-agents';
import { ALL_REPOSITORIES, NO_REPOSITORIES } from './constants';
import { sourceControlProviderSchema } from './source-control';
import { resolveTaskModelIdAlias } from './task-models';

export const TASK_WORKFLOWS = [
  'standard',
  'pr_review',
  'pr_conflict_resolve',
  'scan',
  'mcp_recommendations',
  'setup_onboarding',
  'env_snapshot',
  'eval',
] as const;

export type TaskWorkflow = (typeof TASK_WORKFLOWS)[number];

export const SOURCE_CONTROL_AUTOMATION_WORKFLOWS = [
  'pr_review',
  'pr_conflict_resolve',
] as const satisfies ReadonlyArray<TaskWorkflow>;

export type SourceControlAutomationWorkflow =
  (typeof SOURCE_CONTROL_AUTOMATION_WORKFLOWS)[number];

export const TASK_SURFACES = [
  'web',
  'api',
  'slack',
  'teams',
  'telegram',
  'discord',
  'agentmail',
  'linear',
  'github',
  'gitlab',
  'gitea',
  'bitbucket',
  'ado',
  'system',
] as const;

export type TaskSurface = (typeof TASK_SURFACES)[number];

export const SOURCE_CONTROL_TASK_SURFACES = [
  'github',
  'gitlab',
  'gitea',
  'bitbucket',
  'ado',
] as const satisfies ReadonlyArray<TaskSurface>;

export function isSourceControlTaskSurface(
  surface: TaskSurface | null | undefined,
): boolean {
  return (SOURCE_CONTROL_TASK_SURFACES as readonly string[]).includes(
    surface ?? '',
  );
}

export const TASK_TRIGGERS = [
  'message',
  'webhook',
  'schedule',
  'manual',
] as const;

export type TaskTrigger = (typeof TASK_TRIGGERS)[number];

export const TASK_VISIBILITIES = ['visible', 'hidden'] as const;

export type TaskVisibility = (typeof TASK_VISIBILITIES)[number];

export const TASK_STATES = [
  'active',
  'completed',
  'failed',
  'canceled',
] as const;

export type TaskState = (typeof TASK_STATES)[number];

export const SESSION_GOAL_STATUSES = [
  'active',
  'complete',
  'blocked',
  'budget_limited',
  'canceled',
] as const;

export type SessionGoalStatus = (typeof SESSION_GOAL_STATUSES)[number];

export const DEFAULT_SESSION_GOAL_MAX_CONTINUATIONS = 5;

export const sessionGoalInputSchema = z.object({
  objective: z.string().trim().min(1).max(10_000),
  maxContinuations: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(DEFAULT_SESSION_GOAL_MAX_CONTINUATIONS),
});

export type SessionGoalInput = z.infer<typeof sessionGoalInputSchema>;

export type SessionGoal = SessionGoalInput & {
  generation: string;
  status: SessionGoalStatus;
  continuationsUsed: number;
  blockedReason: string | null;
  completedAt: Date | null;
};

export const RUN_KINDS = ['fresh', 'resume'] as const;

export type RunKind = (typeof RUN_KINDS)[number];

export const TASK_INITIATOR_KINDS = ['user', 'automation'] as const;

export type TaskInitiatorKind = (typeof TASK_INITIATOR_KINDS)[number];

export const COMMIT_AUTHOR_KINDS = ['roomote', 'user', 'external'] as const;

export type CommitAuthorKind = (typeof COMMIT_AUTHOR_KINDS)[number];

export type TaskInitiator =
  | { kind: 'user'; userId: string }
  | {
      kind: 'user';
      externalId: string;
      displayName?: string;
      matchedUserId?: string;
    }
  | {
      kind: 'automation';
      key: BackgroundAutomationKey;
      actor?: { externalId: string; displayName?: string };
      actingUserId?: string;
    };

export function getTaskInitiatorLinkedUserId(
  initiator: TaskInitiator,
): string | null {
  if (initiator.kind === 'automation') {
    return initiator.actingUserId ?? null;
  }

  if ('userId' in initiator) {
    return initiator.userId;
  }

  return initiator.matchedUserId ?? null;
}

export const TaskPayloadKind = {
  StandardTask: 'standard',
  Scan: 'scan',
  McpRecommendations: 'mcp_recommendations',
  SlackAppMention: 'slack_app_mention',
  LinearAgentSession: 'linear_agent_session',
  GithubPrReview: 'github_pr_review',
  GithubPrReviewSync: 'github_pr_review_sync',
  GithubPrReviewFollowUp: 'github_pr_review_follow_up',
  GithubPrConflictResolve: 'github_pr_conflict_resolve',
  SnapshotEnvironment: 'snapshot_environment',
  SnapshotResume: 'snapshot_resume',
} as const;

export type TaskPayloadKind =
  (typeof TaskPayloadKind)[keyof typeof TaskPayloadKind];

export type SuggestionCategory =
  | 'bug'
  | 'security'
  | 'chore'
  | 'feature'
  | 'improvement';

export type SuggestionPriority = 'P0' | 'P1' | 'P2' | 'P3';
export const TASK_SUGGESTION_MESSAGE_METADATA_EVENT_TYPE =
  'roomote.setup_onboarding_suggestion';
export const TASK_SUGGESTION_SOURCES = [
  'suggest_ideas',
  'sentry_triage',
  'dependabot_triage',
  'codeql_triage',
  'security_auditor',
  'code_quality_auditor',
  'ci_failure_triage',
] as const;
export type TaskSuggestionSource = (typeof TASK_SUGGESTION_SOURCES)[number];
export const AUTOMATION_WORK_ITEM_DISPOSITIONS = ['suggest', 'act'] as const;
export type AutomationWorkItemDisposition =
  (typeof AUTOMATION_WORK_ITEM_DISPOSITIONS)[number];

export const WORK_ITEM_KINDS = [
  'suggestion',
  'auto_fix',
  'onboarding',
  'mcp_recommendation',
] as const;
export type WorkItemKind = (typeof WORK_ITEM_KINDS)[number];

export const WORK_ITEM_STATUSES = [
  'open',
  'launching',
  'launched',
  'failed',
  'dismissed',
] as const;
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];

export const WORK_ITEM_ACTIVE_STATUSES: readonly WorkItemStatus[] = [
  'open',
  'launching',
  'launched',
] as const;

export const TRACKED_MESSAGE_SURFACES = [
  'slack',
  'teams',
  'telegram',
  'discord',
  'agentmail',
] as const;
export type TrackedMessageSurface = (typeof TRACKED_MESSAGE_SURFACES)[number];

export const TRACKED_MESSAGE_KINDS = [
  'suggestion_card',
  'automation_thread',
  'mcp_setup_nudge',
  'announcement',
  'stats_post',
  'tool_approval',
] as const;
export type TrackedMessageKind = (typeof TRACKED_MESSAGE_KINDS)[number];

export const RUN_LAUNCH_CLASSES = [
  'human',
  'automation',
  'maintenance',
] as const;

export type RunLaunchClass = (typeof RUN_LAUNCH_CLASSES)[number];

export const REASONING_EFFORT_VALUES = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORT_VALUES)[number];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return REASONING_EFFORT_VALUES.includes(value as ReasoningEffort);
}

const openCodeModelOverrideSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^/\s]+\/.+$/u, 'OpenCode model must use provider/model format.');

export const TASK_MODEL_OVERRIDE_ROLES = [
  'helper',
  'vision',
  'audioVideo',
  'codeReview',
  'explore',
  'planning',
] as const;

export type TaskModelOverrideRole = (typeof TASK_MODEL_OVERRIDE_ROLES)[number];

export const taskModelRoleOverrideSchema = z.object({
  model: openCodeModelOverrideSchema.optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).optional(),
});

export type TaskModelRoleOverride = z.infer<typeof taskModelRoleOverrideSchema>;

export const taskModelRoleOverridesSchema = z.object({
  helper: taskModelRoleOverrideSchema.optional(),
  vision: taskModelRoleOverrideSchema.optional(),
  audioVideo: taskModelRoleOverrideSchema.optional(),
  codeReview: taskModelRoleOverrideSchema.optional(),
  explore: taskModelRoleOverrideSchema.optional(),
  planning: taskModelRoleOverrideSchema.optional(),
} satisfies Record<TaskModelOverrideRole, unknown>);

export type TaskModelRoleOverrides = z.infer<
  typeof taskModelRoleOverridesSchema
>;

export const SUGGESTION_CATEGORIES: readonly SuggestionCategory[] = [
  'bug',
  'security',
  'chore',
  'feature',
  'improvement',
] as const;

export const SUGGESTION_PRIORITIES: readonly SuggestionPriority[] = [
  'P0',
  'P1',
  'P2',
  'P3',
] as const;

export const SUGGESTION_CATEGORY_EMOJIS: Record<SuggestionCategory, string> = {
  bug: '🐛',
  security: '🔒',
  chore: '🧹',
  feature: '✨',
  improvement: '🔧',
};

export const SUGGESTION_CATEGORY_LABELS: Record<SuggestionCategory, string> = {
  bug: 'Bug',
  security: 'Sec',
  chore: 'Chore',
  feature: 'Feat',
  improvement: 'Improv',
};

export const suggestionCategorySet = new Set<string>(SUGGESTION_CATEGORIES);

export const SUGGESTION_PRIORITY_EMOJIS: Record<SuggestionPriority, string> = {
  P0: '🔴',
  P1: '🟠',
  P2: '🟡',
  P3: '🟢',
};

export const SUGGESTION_PRIORITY_LABELS: Record<SuggestionPriority, string> = {
  P0: 'P0',
  P1: 'P1',
  P2: 'P2',
  P3: 'P3',
};

export const suggestionPrioritySet = new Set<string>(SUGGESTION_PRIORITIES);

export const taskPayloadKinds = Object.values(
  TaskPayloadKind,
) as TaskPayloadKind[];

export function isTaskPayloadKind(value: string): value is TaskPayloadKind {
  return taskPayloadKinds.includes(value as TaskPayloadKind);
}

export function isServicesEnabledTaskPayloadKind(
  _type: TaskPayloadKind,
): boolean {
  return true;
}

const RESUMABLE_PAYLOAD_KINDS: ReadonlySet<TaskPayloadKind> = new Set([
  TaskPayloadKind.StandardTask,
  TaskPayloadKind.Scan,
  TaskPayloadKind.GithubPrReviewFollowUp,
  TaskPayloadKind.SlackAppMention,
  TaskPayloadKind.LinearAgentSession,
  TaskPayloadKind.SnapshotResume,
]);

export function isResumableTaskPayloadKind(type: TaskPayloadKind): boolean {
  return RESUMABLE_PAYLOAD_KINDS.has(type);
}

export const EXPIRED_SNAPSHOT_RESUME_ERROR =
  'This task snapshot has expired and can no longer be resumed.';

export function isSnapshotResumable(
  snapshotCreatedAt: Date | null | undefined,
  provider: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (
    !(snapshotCreatedAt instanceof Date) ||
    Number.isNaN(snapshotCreatedAt.getTime())
  ) {
    return false;
  }

  const expiryMs = getSnapshotExpiryMs(provider);
  return expiryMs === null || nowMs - snapshotCreatedAt.getTime() < expiryMs;
}

const COMPLETE_TASK_ON_SNAPSHOT_PAYLOAD_FLAG = '__completeTaskOnSnapshot';

function normalizeTaskPayloadRecord(payload: unknown): Record<string, unknown> {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return {};
  }

  return payload as Record<string, unknown>;
}

export function shouldCompleteTaskOnSnapshot(payload: unknown): boolean {
  return (
    normalizeTaskPayloadRecord(payload)[
      COMPLETE_TASK_ON_SNAPSHOT_PAYLOAD_FLAG
    ] === true
  );
}

export function withCompleteTaskOnSnapshot(
  payload: unknown,
): Record<string, unknown> {
  return {
    ...normalizeTaskPayloadRecord(payload),
    [COMPLETE_TASK_ON_SNAPSHOT_PAYLOAD_FLAG]: true,
  };
}

export function withoutCompleteTaskOnSnapshot(
  payload: unknown,
): Record<string, unknown> {
  const normalizedPayload = normalizeTaskPayloadRecord(payload);
  const { [COMPLETE_TASK_ON_SNAPSHOT_PAYLOAD_FLAG]: _ignored, ...rest } =
    normalizedPayload;

  return rest;
}

export function shouldUseAppTokenOnly(type: TaskPayloadKind): boolean {
  const appTokenOnlyTypes: TaskPayloadKind[] = [
    TaskPayloadKind.GithubPrReview,
    TaskPayloadKind.GithubPrReviewSync,
    TaskPayloadKind.GithubPrReviewFollowUp,
    TaskPayloadKind.GithubPrConflictResolve,
  ];

  return appTokenOnlyTypes.includes(type);
}

export function isPrReviewRun(run: {
  payloadKind?: TaskPayloadKind | string | null;
}): boolean {
  return (
    run.payloadKind === TaskPayloadKind.GithubPrReview ||
    run.payloadKind === TaskPayloadKind.GithubPrReviewSync
  );
}

export function isSessionRequestedReviewRun(run: {
  payloadKind?: TaskPayloadKind | string | null;
  payload?: unknown;
}): boolean {
  if (!isPrReviewRun(run)) {
    return false;
  }
  const payload = run.payload;
  return (
    Boolean(payload) &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    (payload as { fastParentRequestedReview?: unknown })
      .fastParentRequestedReview === true
  );
}

export const codingHarnesses = ['opencode-server'] as const;

export const launchCodingHarnesses = ['opencode-server'] as const;
export type CodingHarness = (typeof codingHarnesses)[number];
export type LaunchCodingHarness = (typeof launchCodingHarnesses)[number];
export const DEFAULT_LAUNCH_CODING_HARNESS: LaunchCodingHarness =
  'opencode-server';

export const DEFAULT_CODING_HARNESS: CodingHarness = 'opencode-server';

export type HarnessModelOverrides = {
  'opencode-server'?: string;
};

export function getHarnessModelOverride(
  overrides: HarnessModelOverrides | null | undefined,
  harness: keyof HarnessModelOverrides,
): string | undefined {
  const override = overrides?.[harness];

  return typeof override === 'string' && override.trim().length > 0
    ? resolveTaskModelIdAlias(override.trim())
    : undefined;
}

export const OPENCODE_BUILD_AGENT = 'build';

export const OPENCODE_ARCHITECT_AGENT = 'architect';

export const isCodingHarness = (runtime: string): runtime is CodingHarness =>
  codingHarnesses.includes(runtime as CodingHarness);

export const isLaunchCodingHarness = (
  runtime: string,
): runtime is LaunchCodingHarness =>
  launchCodingHarnesses.includes(runtime as LaunchCodingHarness);

export function coerceLaunchCodingHarness(
  harness?: string | null,
): LaunchCodingHarness {
  const normalizedHarness = harness ?? '';

  return isLaunchCodingHarness(normalizedHarness)
    ? normalizedHarness
    : DEFAULT_LAUNCH_CODING_HARNESS;
}

export const HARNESS_LABELS: Record<CodingHarness, string> = {
  'opencode-server': 'OpenCode',
};

export function stripRunErrorMarkers(
  error?: string | null,
): string | undefined {
  const sanitizedError = error?.trim();

  if (!sanitizedError) {
    return undefined;
  }

  return sanitizedError;
}

export function hasNonEmptyValue(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export const taskToolActionIds = [
  'simplify',
  'push',
  'create-draft-pr',
  'create-pr',
  'review-code',
  'review-and-fix',
  'address-pr-feedback',
  'capture-visual-proof',
] as const;

export type TaskToolActionId = (typeof taskToolActionIds)[number];

export const taskToolActionIdSchema = z.enum(taskToolActionIds);

export interface TaskToolDispatchPayload {
  actionId: TaskToolActionId;
}

export const taskToolDispatchPayloadSchema = z.object({
  actionId: taskToolActionIdSchema,
});

export function isTaskToolActionId(value: string): value is TaskToolActionId {
  return taskToolActionIds.some((actionId) => actionId === value);
}

type SkillCommandDelimiter = '$' | '/';

export function getSkillCommandDelimiter(
  harness?: CodingHarness,
): SkillCommandDelimiter {
  switch (harness) {
    case 'opencode-server':
    case undefined:
      return '$';
    default:
      return '$';
  }
}

export function getTaskToolInvocation(
  actionId: TaskToolActionId,
  harness?: CodingHarness,
): string {
  return `${getSkillCommandDelimiter(harness)}${actionId}`;
}

export function getTaskToolActionIdFromInvocation(
  text: string,
): TaskToolActionId | undefined {
  const trimmedText = text.trim();

  if (!trimmedText.startsWith('/') && !trimmedText.startsWith('$')) {
    return undefined;
  }

  const actionId = trimmedText.slice(1);

  return isTaskToolActionId(actionId) ? actionId : undefined;
}

export const requestedWorkKinds = [
  'question',
  'plan',
  'implement',
  'unknown',
] as const;

export type RequestedWorkKind = (typeof requestedWorkKinds)[number];

export const requestedWorkKindSources = [
  'explicit_bootstrap',
  'task_tool',
  'llm_classifier',
  'inherited',
  'system_default',
] as const;

export type RequestedWorkKindSource = (typeof requestedWorkKindSources)[number];

export const requestedWorkKindSchema = z.enum(requestedWorkKinds);

export const requestedWorkKindSourceSchema = z.enum(requestedWorkKindSources);

export const requestedWorkKindDecisionSchema = z.object({
  kind: requestedWorkKindSchema,
  source: requestedWorkKindSourceSchema,
  confidence: z.number().nullable().optional(),
});

export type RequestedWorkKindDecision = z.infer<
  typeof requestedWorkKindDecisionSchema
>;

export const SNAPSHOT_CHECK_THRESHOLD_MS = 10 * 60 * 1000;

export const WORKER_HEARTBEAT_INTERVAL_MS = 30 * 1000;

export const WORKER_HEARTBEAT_STALE_MS = 2 * 60 * 1000;

export const runEventSources = [
  'run_lifecycle',
  'worker_runtime',
  'sleep_check',
  'compute_provider',
  'machine_oidc',
  'snapshot_request',
  'snapshot_queue',
  'snapshot_resume',
] as const;

export type RunEventSource = (typeof runEventSources)[number];

export const runEventTypes = [
  'decision',
  'enqueued',
  'started',
  'completed',
  'failed',
  'phase',
  'diagnostic',
] as const;

export type RunEventType = (typeof runEventTypes)[number];

export interface TaskRunCorrelation {
  taskId: string;
  runId: number;
}

export const taskRunDisconnectReasonCodes = [
  'connection_timeout',
  'subscription_error',
  'subscription_closed',
  'connection_refresh_failed',
  'auth_rejected',
  'unsupported_provider',
  'readiness_timeout',
  'run_terminal',
  'run_missing',
  'sandbox_not_ready',
  'provider_stream_error',
  'stream_completed',
] as const;

export type TaskRunDisconnectReasonCode =
  (typeof taskRunDisconnectReasonCodes)[number];

export interface TaskRunDisconnectReason {
  kind: 'disconnect';
  code: TaskRunDisconnectReasonCode;
  source: 'api' | 'web';
  phase?: 'initial' | 'established';
  closeCode?: number | null;
  closeReason?: string | null;
  reconnectAttempt?: number | null;
  reconnectMaxAttempts?: number | null;
  exhausted: boolean;
}

export interface TaskRunTerminalReason {
  kind: 'terminal';
  status: RunStatus;
  errorCode: string | null;
  message: string | null;
}

export interface TaskRunDisconnectEvent {
  correlation: TaskRunCorrelation;
  disconnectReason: TaskRunDisconnectReason;
  terminalReason: TaskRunTerminalReason | null;
}

export interface RunEventDetails extends Record<string, unknown> {
  correlation?: TaskRunCorrelation;
  disconnectReason?: TaskRunDisconnectReason;
  terminalReason?: TaskRunTerminalReason | null;
}

export const computeProviderLaunchModes = [
  'fresh',
  'environment_snapshot',
  'task_snapshot',
  'task_standby',
] as const;

export type ComputeProviderLaunchMode =
  (typeof computeProviderLaunchModes)[number];

export const computeProviderMutationOperations = [
  'create_instance',
  'resume_from_snapshot',
  'enter_standby',
  'resume_from_standby',
  'destroy_instance',
  'write_files',
  'run_command',
  'create_snapshot',
] as const;

export type ComputeProviderMutationOperation =
  (typeof computeProviderMutationOperations)[number];

export interface ComputeProviderMutationEvent {
  provider: ComputeProvider;
  operation: ComputeProviderMutationOperation;
  eventType: Extract<RunEventType, 'started' | 'completed' | 'failed'>;
  instanceId?: string;
  message?: string;
  details?: RunEventDetails;
}

export type ComputeProviderMutationObserver = (
  event: ComputeProviderMutationEvent,
) => Promise<void> | void;

const sharedTaskSchema = z.object({
  userId: z.string().nullish(),
  harness: z.enum(codingHarnesses).optional(),
  computeProvider: z.enum(computeProviders).optional(),
  requestedWorkKindDecision: requestedWorkKindDecisionSchema.optional(),
  slackThreadTs: z.string().nullish(),

  githubLogin: z.string().nullish(),
  githubUserId: z.number().nullish(),

  prSourceControlProvider: sourceControlProviderSchema.nullish(),
  prRepo: z.string().nullish(),
  prNumber: z.number().nullish(),
  prSha: z.string().nullish(),
  githubPrReactionId: z.number().nullish(),
  githubPrReviewCommentId: z.number().nullish(),

  sourceSnapshotId: z.string().nullish(),
  sourceRunId: z.number().nullish(),

  communicationContextSourceRunId: z.number().nullish(),
});

export const linkedWorkItemProviderSchema = z.enum([
  'github',
  'gitlab',
  'gitea',
  'ado',
  'linear',
  'jira',
  'asana',
]);

export const linkedWorkItemSchema = z.object({
  provider: linkedWorkItemProviderSchema,
  identifier: z.string(),
  url: z.string().optional(),
  title: z.string().optional(),
  repository: z.string().optional(),
});

export type LinkedWorkItem = z.infer<typeof linkedWorkItemSchema>;

const sharedTaskPayloadSchema = z.object({
  repo: z.string(),

  sourceControlProvider: sourceControlProviderSchema.optional(),

  repositoryProviders: z
    .record(z.string(), sourceControlProviderSchema)
    .optional(),

  sourceControlHost: z.string().optional(),

  prAction: z.enum(prActions).optional(),

  githubPrRepo: z.string().optional(),
  githubPrNumber: z.number().optional(),
  githubPrSha: z.string().optional(),

  visibleInTranscript: z.boolean().optional(),

  branch: z.string().optional(),

  allowMissingBranchFallback: z.boolean().optional(),

  sha: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/i)
    .optional(),

  environmentId: z.guid().optional(),

  environmentDefinitionId: z.guid().optional(),

  preparesEnvironment: z.boolean().optional(),

  verifiesEnvironmentId: z.guid().optional(),

  selectedRepositories: z.array(z.string()).min(1).optional(),

  configuration: z
    .object({
      mode: z.string().optional(),
    })
    .optional(),

  port: z.number().min(1024).max(65535).optional(),

  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).optional(),

  harnessModelOverrides: z
    .object({
      'opencode-server': openCodeModelOverrideSchema.optional(),
    })
    .optional(),

  modelRoleOverrides: taskModelRoleOverridesSchema.optional(),

  linkedWorkItems: z.array(linkedWorkItemSchema).optional(),

  communicationProvider: communicationProviderSchema.optional(),
  communicationTeamId: z.string().optional(),
  communicationTeamDomain: z.string().optional(),
  communicationGuildId: z.string().optional(),
  communicationServiceUrl: z.string().optional(),
  communicationChannelId: z.string().optional(),
  communicationThreadId: z.string().optional(),
  communicationMessageId: z.string().optional(),
  communicationContextInherited: z.boolean().optional(),
  fastAgentParent: fastAgentParentSchema.optional(),
  reportConsumer: taskReportConsumerSchema.optional(),
  liveTaskStream: z.boolean().optional(),
  fastAgentSessionId: z.guid().optional(),
  fastParentRequestedReview: z.boolean().optional(),
  communicationSourceEventId: z.string().optional(),
  launchIdempotencyKey: z.string().trim().min(1).max(256).optional(),
  discordReactionChannelId: z.string().optional(),
  discordReactionMessageId: z.string().optional(),
  discordIntakeAckPending: z.boolean().optional(),
  telegramTaskTopic: z.boolean().optional(),
  discordTaskThread: z.boolean().optional(),

  channel: z.string().optional(),
  slackChannel: z.string().optional(),
  teamId: z.string().optional(),
  slackTeamId: z.string().optional(),
  teamDomain: z.string().optional(),
  slackTeamDomain: z.string().optional(),
  thread_ts: z.string().optional(),
  slackThreadTs: z.string().optional(),
  slackConversationUrl: z.string().url().optional(),

  teamsTeamId: z.string().optional(),
  teamsTenantId: z.string().optional(),
  teamsServiceUrl: z.string().optional(),
  teamsChannelId: z.string().optional(),
  teamsConversationId: z.string().optional(),
  teamsThreadId: z.string().optional(),
  teamsMessageId: z.string().optional(),

  automationWorkItemId: z.string().optional(),

  customAutomationId: z.string().optional(),
  backgroundAutomationKey: z.string().optional(),
});

const queuedSnapshotResumeSlackMessageSchema = z.object({
  text: z.string(),
  user: z.string(),
  userId: z.string().optional(),
  ts: z.string(),
  images: z.array(z.string()).optional(),
  formattedPrompt: z.string().optional(),
  turnPolicy: z
    .object({
      reactionsAllowed: z.boolean().optional(),
    })
    .optional(),
  contextOnly: z.boolean().optional(),
});

const queuedSnapshotResumeLinearMessageSchema = z.object({
  sessionId: z.string(),
  organizationId: z.string(),
  action: z.enum(['created', 'create', 'prompted']),
  payload: z.unknown(),
  userId: z.string().optional(),
  timestamp: z.number(),
});

const queuedSnapshotResumeCommunicationMessageSchema =
  queuedCommunicationMessageSchema.extend({
    provider: communicationProviderSchema,
  });

const githubPullRequestReviewFollowUpSourceSchema = z
  .enum(['explicit_fix', 'github_mention'])
  .transform(() => 'github_mention' as const);

const githubPullRequestReviewFollowUpPayloadSchema =
  sharedTaskPayloadSchema.extend({
    prNumber: z.number(),
    prTitle: z.string(),
    commentId: z.number().optional(),
    commentBody: z.string(),
    followUpSource: githubPullRequestReviewFollowUpSourceSchema.optional(),
  });

const snapshotResumePromptFallbackTaskSchema = z.object({
  type: z.literal(TaskPayloadKind.GithubPrReviewFollowUp),
  userId: z.string().optional(),
  githubLogin: z.string().optional(),
  githubUserId: z.number().optional(),
  payload: githubPullRequestReviewFollowUpPayloadSchema,
});

export const githubPullRequestReviewFollowUpSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.GithubPrReviewFollowUp),
  payload: githubPullRequestReviewFollowUpPayloadSchema,
});

export type GithubPullRequestReviewFollowUpTask = z.infer<
  typeof githubPullRequestReviewFollowUpSchema
>;

export const githubPullRequestReviewOpenSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.GithubPrReview),
  payload: sharedTaskPayloadSchema.extend({
    prNumber: z.number(),
    prTitle: z.string(),
    prUrl: z.string(),
    headSha: z.string(),
    latestObservedHeadSha: z.string().optional(),
    branchName: z.string().optional(),
    targetBranch: z.string().optional(),
    relayReviewResultsToTask: z.boolean().optional(),
    linkedTaskId: z.string().optional(),
    linkedTaskRelayLookupPending: z.boolean().optional(),
    linkedReviewHandoffTarget: z
      .enum(['fast_parent', 'implementation_task'])
      .optional(),
  }),
});

export type GithubPullRequestReviewOpenTask = z.infer<
  typeof githubPullRequestReviewOpenSchema
>;

export const githubPullRequestReviewSyncSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.GithubPrReviewSync),
  payload: sharedTaskPayloadSchema.extend({
    prNumber: z.number(),
    prTitle: z.string(),
    prUrl: z.string(),
    headSha: z.string(),
    latestObservedHeadSha: z.string().optional(),
    branchName: z.string().optional(),
    targetBranch: z.string().optional(),
    relayReviewResultsToTask: z.boolean().optional(),
    linkedTaskId: z.string().optional(),
    linkedTaskRelayLookupPending: z.boolean().optional(),
    linkedReviewHandoffTarget: z
      .enum(['fast_parent', 'implementation_task'])
      .optional(),
  }),
});

export type GithubPullRequestReviewSyncTask = z.infer<
  typeof githubPullRequestReviewSyncSchema
>;

export const githubPrConflictResolveSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.GithubPrConflictResolve),
  payload: sharedTaskPayloadSchema.extend({
    prNumber: z.number(),
    prTitle: z.string(),
    prUrl: z.string(),
    headRef: z.string(),
    baseRef: z.string(),
  }),
});

export type GithubPrConflictResolveTask = z.infer<
  typeof githubPrConflictResolveSchema
>;

export const workspaceReadinessSchema = z.enum([
  'environment_backed',
  'bare_repo',
]);

export type WorkspaceReadiness = z.infer<typeof workspaceReadinessSchema>;

export const slackAppMentionSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.SlackAppMention),
  payload: sharedTaskPayloadSchema.extend({
    channel: z.string(),
    teamId: z.string().optional(),
    user: z.string().optional(),
    text: z.string(),
    agentPromptText: z.string().optional(),
    slackMessageContext: z.string().optional(),
    ackEmoji: z.string().optional(),
    completionEmoji: z.string().optional(),
    ts: z.string(),
    thread_ts: z.string().optional(),
    images: z.array(z.string()).optional(),
    webPath: z.string().optional(),
    workspaceReadiness: workspaceReadinessSchema.optional(),
    readinessMessage: z.string().optional(),
    threadMessages: z
      .array(
        z.object({
          user: z.string(),
          username: z.string().optional(),
          text: z.string(),
          ts: z.string(),
          bot_id: z.string().optional(),
          type: z.string(),
        }),
      )
      .optional(),
    latestOwnBotReplyText: z.string().optional(),
    latestOwnBotReplyTs: z.string().optional(),
  }),
});

export type SlackAppMentionTask = z.infer<typeof slackAppMentionSchema>;

export const linearAgentSessionSchema = sharedTaskSchema
  .omit({ githubLogin: true, githubUserId: true })
  .extend({
    type: z.literal(TaskPayloadKind.LinearAgentSession),
    linearSessionId: z.string(),
    linearIssueId: z.string().optional(),
    linearOrganizationId: z.string(),
    payload: sharedTaskPayloadSchema.extend({
      sessionId: z.string(),
      organizationId: z.string(),
      action: z.enum(['created', 'create', 'prompted']),
      issueId: z.string(),
      issueIdentifier: z.string(),
      issueTitle: z.string(),
      issueDescription: z.string().optional(),
      issueUrl: z.string(),
      commentBody: z.string().optional(),
      commentId: z.string().optional(),
      userId: z.string().optional(),
      username: z.string().optional(),
      previousComments: z
        .array(
          z.object({
            id: z.string(),
            body: z.string(),
            userId: z.string().optional(),
            username: z.string().optional(),
            createdAt: z.string().optional(),
          }),
        )
        .optional(),
      guidance: z
        .object({
          system: z.string().optional(),
          instructions: z.string().optional(),
        })
        .optional(),
    }),
  });

export type LinearAgentSessionTask = z.infer<typeof linearAgentSessionSchema>;

const standardTaskBootstrapSchema = z
  .object({
    skill: z.enum(['explain-repo-code', 'plan-repo-implementation']).optional(),
    interactiveMode: z.boolean().optional(),
  })
  .optional();

const delegatedTaskPayloadSchema = sharedTaskPayloadSchema.extend({
  description: z.string().optional(),
  suppressNonTerminalRepliesWithoutTurn: z.boolean().optional(),
  requiresTerminalCloseoutWithoutTurn: z.boolean().optional(),
  agentPromptText: z.string().optional(),
  images: z.array(z.string()).optional(),
  blank: z.boolean().optional(),
  bootstrap: standardTaskBootstrapSchema,
  notifySourceRunOnSettle: z.boolean().optional(),
});

export function getNotifySourceRunOnSettleFromPayload(
  payload: unknown,
): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }

  return (payload as Record<string, unknown>).notifySourceRunOnSettle === true;
}

export const standardTaskSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.StandardTask),
  payload: delegatedTaskPayloadSchema,
});

export type StandardTask = z.infer<typeof standardTaskSchema>;

const suggestedTasksPayloadSchema = delegatedTaskPayloadSchema.extend({
  trigger: z.enum(['onboarding', 'scheduled']).optional(),
  notifySlack: z.boolean().optional(),
  suggestionSource: z.enum(TASK_SUGGESTION_SOURCES).optional(),
  historicalThreadFeedbackDebugSnippet: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional(),
  selectedRepositoryIds: z.array(z.guid()).min(1).optional(),
});

export const suggestedTasksTaskSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.Scan),
  payload: suggestedTasksPayloadSchema,
});

export type SuggestedTasksTask = z.infer<typeof suggestedTasksTaskSchema>;

const currentMcpConfigSchema = z.object({
  enabledIntegrationIds: z.array(z.string()).optional(),
  configuredCustomServerIds: z.array(z.string()).optional(),
  configuredWorkspaceServerIds: z.array(z.string()).optional(),
});

const mcpRecommendationsPayloadSchema = delegatedTaskPayloadSchema.extend({
  sourceTaskId: z.string().trim().min(1),
  slackChannel: z.string().trim().min(1),
  installerUserId: z.string().trim().min(1).optional(),
  currentConfig: currentMcpConfigSchema.optional(),
});

export const mcpRecommendationsTaskSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.McpRecommendations),
  payload: mcpRecommendationsPayloadSchema,
});

export type McpRecommendationsTask = z.infer<
  typeof mcpRecommendationsTaskSchema
>;

export const snapshotEnvironmentAttachmentSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== 'object') {
      return value;
    }

    const attachment = value as {
      source?: unknown;
      sourceSnapshotId?: unknown;
      sourceSnapshotCreatedAt?: unknown;
    };

    if (
      attachment.source === 'active_snapshot_row' &&
      !('sourceSnapshotId' in attachment) &&
      !('sourceSnapshotCreatedAt' in attachment)
    ) {
      return {
        ...attachment,
        source: 'legacy_active_snapshot_row',
      };
    }

    return value;
  },
  z.discriminatedUnion('source', [
    z.object({
      source: z.literal('active_snapshot_row'),
      environmentSnapshotId: z.guid(),
      sourceSnapshotId: z.string().nullable(),
      sourceSnapshotCreatedAt: z.string().datetime().nullable(),
    }),
    z.object({
      source: z.literal('pending_snapshot_row'),
      environmentSnapshotId: z.guid(),
      claimedAt: z.string().datetime(),
    }),
    z.object({
      source: z.literal('legacy_active_snapshot_row'),
      environmentSnapshotId: z.guid(),
    }),
    z.object({
      source: z.literal('legacy_sandbox_row'),
      legacySnapshotId: z.string().min(1),
    }),
  ]),
);

export type SnapshotEnvironmentAttachment = z.infer<
  typeof snapshotEnvironmentAttachmentSchema
>;

export const snapshotEnvironmentSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.SnapshotEnvironment),
  payload: sharedTaskPayloadSchema.omit({ environmentId: true }).extend({
    environmentId: z.guid(),
    environmentSnapshotAttachment:
      snapshotEnvironmentAttachmentSchema.optional(),
  }),
});

export type SnapshotEnvironmentTask = z.infer<typeof snapshotEnvironmentSchema>;

export const snapshotResumeSchema = sharedTaskSchema.extend({
  type: z.literal(TaskPayloadKind.SnapshotResume),
  linearSessionId: z.string().optional(),
  linearIssueId: z.string().optional(),
  linearOrganizationId: z.string().optional(),
  slackThreadTs: z.string().nullish(),
  payload: sharedTaskPayloadSchema.extend({
    sourceSnapshotId: z.string(),
    sourceRunId: z.number(),
    channel: z.string().optional(),
    slackChannel: z.string().optional(),
    thread_ts: z.string().optional(),
    slackOriginMessageTs: z.string().optional(),
    ackEmoji: z.string().optional(),
    completionEmoji: z.string().optional(),
    resumePrompt: z.string().optional(),
    resumeQuoteText: z.string().optional(),
    resumePromptSource: z.string().optional(),
    resumePromptClientMessageId: z.string().optional(),
    resumePromptUserId: z.string().optional(),
    resumePromptImages: z.array(z.string()).optional(),
    queuedSlackMessages: z
      .array(queuedSnapshotResumeSlackMessageSchema)
      .optional(),
    queuedCommunicationMessages: z
      .array(queuedSnapshotResumeCommunicationMessageSchema)
      .optional(),
    queuedLinearMessages: z
      .array(queuedSnapshotResumeLinearMessageSchema)
      .optional(),
    resumePromptFallbackTask: snapshotResumePromptFallbackTaskSchema.optional(),
    description: z.string().optional(),
    text: z.string().optional(),
    commentBody: z.string().optional(),
    images: z.array(z.string()).optional(),
  }),
});

export type SnapshotResumeTask = z.infer<typeof snapshotResumeSchema>;
export type SnapshotResumePromptFallbackTask = z.infer<
  typeof snapshotResumePromptFallbackTaskSchema
>;

function getNonEmptyTaskPayloadString(
  payload: unknown,
  key: string,
): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const value = (payload as Record<string, unknown>)[key];

  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function getCommunicationProviderFromTaskPayload(
  payload: unknown,
): CommunicationProvider | null {
  const explicitProvider = getNonEmptyTaskPayloadString(
    payload,
    'communicationProvider',
  );

  if (isCommunicationProvider(explicitProvider)) {
    return explicitProvider;
  }

  if (
    getSlackChannelFromTaskPayload(payload) ||
    getSlackThreadTsFromTaskPayload(payload) ||
    getSlackTeamIdFromTaskPayload(payload)
  ) {
    return 'slack';
  }

  if (
    getNonEmptyTaskPayloadString(payload, 'teamsChannelId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsConversationId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsThreadId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsMessageId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsTeamId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsTenantId') ||
    getNonEmptyTaskPayloadString(payload, 'teamsServiceUrl')
  ) {
    return 'teams';
  }

  return null;
}

export function getCommunicationTeamIdFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationTeamId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsTeamId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsTenantId') ??
    getSlackTeamIdFromTaskPayload(payload)
  );
}

export function getCommunicationTeamDomainFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationTeamDomain') ??
    getSlackTeamDomainFromTaskPayload(payload)
  );
}

export function getCommunicationGuildIdFromTaskPayload(
  payload: unknown,
): string | null {
  return getNonEmptyTaskPayloadString(payload, 'communicationGuildId');
}

export function getCommunicationServiceUrlFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationServiceUrl') ??
    getNonEmptyTaskPayloadString(payload, 'teamsServiceUrl')
  );
}

export function getCommunicationTenantIdFromTaskPayload(
  payload: unknown,
): string | null {
  return getNonEmptyTaskPayloadString(payload, 'teamsTenantId');
}

export function getCommunicationChannelFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationChannelId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsConversationId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsChannelId') ??
    getSlackChannelFromTaskPayload(payload)
  );
}

export function getCommunicationThreadIdFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationThreadId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsThreadId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsMessageId') ??
    getSlackThreadTsFromTaskPayload(payload)
  );
}

export function getCommunicationMessageIdFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'communicationMessageId') ??
    getNonEmptyTaskPayloadString(payload, 'teamsMessageId')
  );
}

export function populateCommunicationMetadata(
  payload: Record<string, unknown>,
  options: {
    sourcePayload?: unknown;
    teamId?: string | null;
    guildId?: string | null;
    teamDomain?: string | null;
    serviceUrl?: string | null;
    channelId?: string | null;
    threadId?: string | null;
    messageId?: string | null;
  } = {},
): void {
  const provider = getCommunicationProviderFromTaskPayload(
    options.sourcePayload,
  );
  if (provider) payload.communicationProvider = provider;

  const fromOptionOrSource = (
    option: string | null | undefined,
    sourceValue: string | null,
  ): string | null => {
    if (typeof option === 'string' && hasNonEmptyValue(option)) {
      return option;
    }
    return sourceValue;
  };

  const values = [
    [
      'communicationTeamId',
      fromOptionOrSource(
        options.teamId,
        getCommunicationTeamIdFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationGuildId',
      fromOptionOrSource(
        options.guildId,
        getCommunicationGuildIdFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationTeamDomain',
      fromOptionOrSource(
        options.teamDomain,
        getCommunicationTeamDomainFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationServiceUrl',
      fromOptionOrSource(
        options.serviceUrl,
        getCommunicationServiceUrlFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationChannelId',
      fromOptionOrSource(
        options.channelId,
        getCommunicationChannelFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationThreadId',
      fromOptionOrSource(
        options.threadId,
        getCommunicationThreadIdFromTaskPayload(options.sourcePayload),
      ),
    ],
    [
      'communicationMessageId',
      fromOptionOrSource(
        options.messageId,
        getCommunicationMessageIdFromTaskPayload(options.sourcePayload),
      ),
    ],
  ] as const;

  for (const [key, value] of values) {
    if (hasNonEmptyValue(value ?? undefined)) payload[key] = value;
  }
}

export function getDiscordReactionTargetFromTaskPayload(payload: unknown): {
  channelId: string;
  messageId: string;
} | null {
  const reactionChannelId = getNonEmptyTaskPayloadString(
    payload,
    'discordReactionChannelId',
  );
  const reactionMessageId = getNonEmptyTaskPayloadString(
    payload,
    'discordReactionMessageId',
  );

  if (reactionChannelId && reactionMessageId) {
    return { channelId: reactionChannelId, messageId: reactionMessageId };
  }

  const channelId =
    getCommunicationThreadIdFromTaskPayload(payload) ??
    getCommunicationChannelFromTaskPayload(payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(payload);

  if (!channelId || !messageId) {
    return null;
  }

  return { channelId, messageId };
}

export function getDiscordIntakeAckReactionTargetFromTaskPayload(
  payload: unknown,
): { channelId: string; messageId: string } | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  if (
    (payload as { discordIntakeAckPending?: unknown })
      .discordIntakeAckPending !== true
  ) {
    return null;
  }

  const channelId = getNonEmptyTaskPayloadString(
    payload,
    'discordReactionChannelId',
  );
  const messageId = getNonEmptyTaskPayloadString(
    payload,
    'discordReactionMessageId',
  );

  if (!channelId || !messageId) {
    return null;
  }

  return { channelId, messageId };
}

export function getSlackChannelFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'channel') ??
    getNonEmptyTaskPayloadString(payload, 'slackChannel')
  );
}

export function getSlackTeamIdFromTaskPayload(payload: unknown): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'teamId') ??
    getNonEmptyTaskPayloadString(payload, 'slackTeamId')
  );
}

export function getSlackTeamDomainFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'teamDomain') ??
    getNonEmptyTaskPayloadString(payload, 'slackTeamDomain')
  );
}

export function getSlackThreadTsFromTaskPayload(
  payload: unknown,
): string | null {
  return (
    getNonEmptyTaskPayloadString(payload, 'thread_ts') ??
    getNonEmptyTaskPayloadString(payload, 'slackThreadTs')
  );
}

export function getSlackConversationUrlFromTaskPayload(
  payload: unknown,
): string | null {
  return getNonEmptyTaskPayloadString(payload, 'slackConversationUrl');
}

export function populateSnapshotResumeSlackMetadata(
  payload: Record<string, unknown>,
  options: {
    sourcePayload?: unknown;
    teamId?: string | null;
    teamDomain?: string | null;
    channel?: string | null;
    threadTs?: string | null;
    conversationUrl?: string | null;
  } = {},
): void {
  const teamId =
    (hasNonEmptyValue(options.teamId ?? undefined) ? options.teamId : null) ??
    getSlackTeamIdFromTaskPayload(options.sourcePayload);

  if (teamId) {
    payload.teamId = teamId;
    payload.slackTeamId = teamId;
  }

  const teamDomain =
    (hasNonEmptyValue(options.teamDomain ?? undefined)
      ? options.teamDomain
      : null) ?? getSlackTeamDomainFromTaskPayload(options.sourcePayload);

  if (teamDomain) {
    payload.teamDomain = teamDomain;
  }

  const channel =
    (hasNonEmptyValue(options.channel ?? undefined) ? options.channel : null) ??
    getSlackChannelFromTaskPayload(options.sourcePayload);

  if (channel) {
    payload.channel = channel;
    payload.slackChannel = channel;
  }

  const threadTs =
    (hasNonEmptyValue(options.threadTs ?? undefined)
      ? options.threadTs
      : null) ?? getSlackThreadTsFromTaskPayload(options.sourcePayload);

  if (threadTs) {
    payload.thread_ts = threadTs;
  }

  const conversationUrl =
    (hasNonEmptyValue(options.conversationUrl ?? undefined)
      ? options.conversationUrl
      : null) ?? getSlackConversationUrlFromTaskPayload(options.sourcePayload);

  if (conversationUrl) {
    payload.slackConversationUrl = conversationUrl;
  }
}

export function populateSnapshotResumeCommunicationMetadata(
  payload: Record<string, unknown>,
  options: {
    provider?: CommunicationProvider | null;
    sourcePayload?: unknown;
    teamId?: string | null;
    guildId?: string | null;
    teamDomain?: string | null;
    serviceUrl?: string | null;
    channelId?: string | null;
    threadId?: string | null;
    messageId?: string | null;
  } = {},
): void {
  populateCommunicationMetadata(payload, options);
  if (options.provider) payload.communicationProvider = options.provider;
}

export const taskSpecSchema = z.discriminatedUnion('type', [
  githubPullRequestReviewFollowUpSchema,
  githubPullRequestReviewOpenSchema,
  githubPullRequestReviewSyncSchema,
  githubPrConflictResolveSchema,
  slackAppMentionSchema,
  linearAgentSessionSchema,
  standardTaskSchema,
  suggestedTasksTaskSchema,
  mcpRecommendationsTaskSchema,
  snapshotEnvironmentSchema,
  snapshotResumeSchema,
]);

export type TaskSpec = z.infer<typeof taskSpecSchema>;

export type TaskPayload<T extends TaskPayloadKind = TaskPayloadKind> = Extract<
  TaskSpec,
  { type: T }
>['payload'];

type TaskWorkspacePayload = {
  repo?: string;
  branch?: string;
  allowMissingBranchFallback?: boolean;
  sha?: string;
  sourceControlHost?: string;
  environmentId?: string;
  selectedRepositories?: string[];
};

export type TaskWorkspace =
  | {
      type: 'no_repositories';
    }
  | {
      type: 'repository';
      repo: string;
      branch?: string;
      allowMissingBranchFallback?: boolean;
      sha?: string;
      sourceControlHost?: string;
    }
  | {
      type: 'repository_set';
      repositories: string[];
      sourceControlHost?: string;
    }
  | {
      type: 'all_repositories';
    }
  | {
      type: 'environment';
      environmentId: string;
      sourceRepo?: string;
      sourceBranch?: string;
      allowMissingBranchFallback?: boolean;
      sourceSha?: string;
    };

function normalizeSelectedRepositories(
  repositories?: string[],
): string[] | undefined {
  if (!repositories) {
    return undefined;
  }

  const normalized = [...new Set(repositories.filter(Boolean))];
  return normalized.length > 0 ? normalized : undefined;
}

export function resolveTaskWorkspace(
  payload: TaskWorkspacePayload,
): TaskWorkspace {
  if (payload.environmentId) {
    return {
      type: 'environment',
      environmentId: payload.environmentId,
      sourceRepo: payload.repo,
      sourceBranch: payload.branch,
      ...(payload.allowMissingBranchFallback
        ? { allowMissingBranchFallback: true }
        : {}),
      sourceSha: payload.sha,
    };
  }

  if (payload.repo === NO_REPOSITORIES) {
    return { type: 'no_repositories' };
  }

  if (payload.repo === ALL_REPOSITORIES) {
    const repositories = normalizeSelectedRepositories(
      payload.selectedRepositories,
    );

    return repositories
      ? {
          type: 'repository_set',
          repositories,
          sourceControlHost: payload.sourceControlHost,
        }
      : {
          type: 'all_repositories',
        };
  }

  if (!payload.repo) {
    throw new Error(
      'Invalid workspace payload: expected repo or environmentId.',
    );
  }

  return {
    type: 'repository',
    repo: payload.repo,
    branch: payload.branch,
    ...(payload.allowMissingBranchFallback
      ? { allowMissingBranchFallback: true }
      : {}),
    sha: payload.sha,
    sourceControlHost: payload.sourceControlHost,
  };
}

export function isPrReviewTaskRun(
  type: TaskPayloadKind,
  _payload: TaskPayload,
): _payload is
  | TaskPayload<typeof TaskPayloadKind.GithubPrReview>
  | TaskPayload<typeof TaskPayloadKind.GithubPrReviewSync> {
  return (
    type === TaskPayloadKind.GithubPrReview ||
    type === TaskPayloadKind.GithubPrReviewSync
  );
}

export enum RunStatus {
  Pending = 'pending',
  Dequeued = 'dequeued',
  Processing = 'processing',
  Preparing = 'preparing',
  Spawning = 'spawning',
  Connecting = 'connecting',
  Running = 'running',
  Completed = 'completed',
  Failed = 'failed',
  Canceled = 'canceled',
  Idle = 'idle',
}

export const bootingRunStatuses = [
  RunStatus.Pending,
  RunStatus.Dequeued,
  RunStatus.Processing,
  RunStatus.Preparing,
  RunStatus.Spawning,
  RunStatus.Connecting,
] as const;

export const TaskRunErrorCode = {
  DockerDaemonUnreachable: 'docker_daemon_unreachable',
  DockerImageMissing: 'docker_image_missing',
  DockerAddressPoolExhausted: 'docker_address_pool_exhausted',
  DockerPortInUse: 'docker_port_in_use',
  DockerReleaseArchiveMissing: 'docker_release_archive_missing',
  DockerWorkerStartTimeout: 'docker_worker_start_timeout',
  DockerWorkerExitedEarly: 'docker_worker_exited_early',
  DockerWorkerFetchFailed: 'docker_worker_fetch_failed',
  DeploymentReadOnly: 'deployment_read_only',
} as const;

export type TaskRunErrorCode =
  (typeof TaskRunErrorCode)[keyof typeof TaskRunErrorCode];

export const activeRunStatuses = [
  ...bootingRunStatuses,
  RunStatus.Running,
  RunStatus.Idle,
] as const;

export const doneRunStatuses = [
  RunStatus.Completed,
  RunStatus.Failed,
  RunStatus.Canceled,
  RunStatus.Idle,
] as const;

export const runningRunStatuses = [RunStatus.Running, RunStatus.Idle] as const;

const runningStatuses = new Set<RunStatus>(runningRunStatuses);

export const exitedRunStatuses = [
  RunStatus.Completed,
  RunStatus.Failed,
  RunStatus.Canceled,
] as const;

const exitedStatuses = new Set<RunStatus>(exitedRunStatuses);

export const isBootingRunStatus = (status?: RunStatus): boolean =>
  !!status && !runningStatuses.has(status) && !exitedStatuses.has(status);

export const isRunningRunStatus = (status?: RunStatus): boolean =>
  !!status && runningStatuses.has(status);

export const isExitedRunStatus = (status?: RunStatus): boolean =>
  !!status && exitedStatuses.has(status);

export function buildTaskRunDisconnectEvent(input: {
  taskId: string;
  runId: number;
  reasonCode: TaskRunDisconnectReasonCode;
  source: 'api' | 'web';
  status: RunStatus;
  errorCode?: string | null;
  error?: string | null;
}): TaskRunDisconnectEvent {
  return {
    correlation: {
      taskId: input.taskId,
      runId: input.runId,
    },
    disconnectReason: {
      kind: 'disconnect',
      code: input.reasonCode,
      source: input.source,
      exhausted: false,
    },
    terminalReason: isExitedRunStatus(input.status)
      ? {
          kind: 'terminal',
          status: input.status,
          errorCode: input.errorCode ?? null,
          message: input.error ?? null,
        }
      : null,
  };
}

export const environmentSetupStates = [
  'running',
  'completed',
  'completed_with_warnings',
  'failed',
] as const;

export type EnvironmentSetupState = (typeof environmentSetupStates)[number];

export type TaskPhase =
  | 'idle'
  | 'waiting_for_sandbox_provider'
  | 'waiting_for_prompt'
  | 'waiting_for_user_input'
  | 'running'
  | 'stopped'
  | 'shutting_down';

export const TASK_PHASES: readonly TaskPhase[] = [
  'idle',
  'waiting_for_sandbox_provider',
  'waiting_for_prompt',
  'waiting_for_user_input',
  'running',
  'stopped',
  'shutting_down',
] as const;

export type TaskStateEvent = 'taskStarted' | 'taskCompleted' | 'taskAborted';

export interface TaskStatusEvent {
  phase: TaskPhase;
  taskStateEvent: TaskStateEvent | null;
  sessionId: string | undefined;
  isConnected: boolean;
  sleepRemainingMs: number | null;
  lastErrorMessage: string | undefined;
}

export const WORKING_TASK_PHASES = new Set<TaskPhase>(['running']);

export const ACTIVE_TASK_PHASES = new Set<TaskPhase>([
  'running',
  'waiting_for_user_input',
]);

export function isActiveTaskPhase(phase: TaskPhase): boolean {
  return ACTIVE_TASK_PHASES.has(phase);
}

export function isActivelyRunningTask(
  status?: RunStatus | null,
  taskPhase?: string | null,
): boolean {
  if (!status) {
    return false;
  }

  if (exitedStatuses.has(status)) {
    return false;
  }

  if (isBootingRunStatus(status)) {
    return true;
  }

  if (status === RunStatus.Idle) {
    return false;
  }

  if (status === RunStatus.Running) {
    if (!taskPhase) {
      return true;
    }

    return WORKING_TASK_PHASES.has(taskPhase as TaskPhase);
  }

  return false;
}

export function isTaskExecutingTurn(
  status?: RunStatus | null,
  taskPhase?: string | null,
): boolean {
  if (!status) {
    return false;
  }

  if (exitedStatuses.has(status)) {
    return false;
  }

  if (isBootingRunStatus(status)) {
    return true;
  }

  if (status === RunStatus.Running && !taskPhase) {
    return true;
  }

  return WORKING_TASK_PHASES.has(taskPhase as TaskPhase);
}

export type PullRequestStatus = 'open' | 'draft' | 'merged' | 'closed';
