import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  type BackgroundAutomationKey,
  type TaskSpec,
  type CodingHarness,
  type ComputeProvider,
  type SnapshotResumeTask,
  type RunLaunchClass,
  type SourceControlProvider,
  type TaskInitiator,
  type TaskSurface,
  type TaskTrigger,
  type TaskVisibility,
  type TaskWorkflow,
  type TaskPhase,
  RunStatus,
  TaskPayloadKind,
  TASK_KICKOFF_MESSAGE_SOURCE,
  activeRunStatuses,
  DEFAULT_DELEGATED_KEEPALIVE_MS,
  DEFAULT_KEEPALIVE_MS,
  DEFAULT_LAUNCH_CODING_HARNESS,
  getDisplayModelProviderId,
  getTaskInitiatorLinkedUserId,
  getFastAgentParentFromPayload,
  getTaskReportConsumerFromPayload,
  getPrimaryPortFromConfig,
  isConfiguredEnvValue,
  isReasoningEffort,
  MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE,
  normalizeDeploymentModelConfig,
  resolveTaskRuntimePolicy,
  resolveTaskWorkspace,
  resolveComputeProviderTarget,
  populateCommunicationMetadata,
  sourceControlProviderSchema,
  TASK_TIMEOUT_MS,
  isManagedDeploymentReadOnly,
  isRoomoteDeploymentDisabled,
} from '@roomote/types';
import { captureUserStartedSessionCreated } from './session-telemetry';
import { Env, isRoomoteCloudEnabled } from '@roomote/env';
import {
  type TaskRun,
  type DatabaseTransaction,
  db,
  releaseAgentSafetyStopForResume,
  deploymentSettings,
  ensureAutomationRowsOnce,
  ensureSessionForTask,
  isChatGptSubscriptionConnected,
  createChatInitiationOrder,
  createTaskWithRetry,
  markTaskStartParallelCountEndedAt,
  projectPendingPrReviewEventsForAssociation,
  isChatInitiationProvider,
  recordUserChatInitiationProvider,
  recordTaskStartParallelCount,
  syncTaskStateFromRuns,
  taskPullRequests,
  taskRuns,
  taskMessages,
  tasks,
  users,
  environments,
  sessions,
  sessionTasks,
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  recordSnapshotResumeEvent,
  recordTaskRunLifecycleEvent,
  resolveDefaultComputeProvider,
  resolveWorkspaceRepositoryProviders,
  resolveWorkspaceSourceControlHost,
  sql,
} from '@roomote/db/server';
import { type Redis, getRedis } from '@roomote/redis';
import {
  captureActivationTaskCreated,
  captureEvent,
  captureTaskSettled,
} from '@roomote/telemetry/server';
import { generateTaskRunTitle, hasDeterministicTaskRunTitle } from '../utils';
import { DEFAULT_STANDARD_TASK_MODEL_PROVIDER } from '../task-runtime-defaults';
import {
  evaluateCommitAuthor,
  findLatestGithubIdentityForUser,
  type MatchedHumanActor,
} from './commit-author';
import { resolveEffectiveHarnessModelState } from './harness-model-overrides';
import {
  generateLlmTaskTitle,
  isFallbackTaskTitle,
  LLM_TITLE_LOCKED_CHECKPOINT,
} from './llm-task-title';
import { resolveRequestedWorkKindDecision } from './requested-work-kind';
import { withAutomationScanReplyPolicy } from './automation-scan-chat-policy';

enum TaskRunQueueKeys {
  Queue = 'queue:cloud-jobs:v2',
  Entries = 'queue:cloud-jobs:v2:entries',
  EntryScopes = 'queue:cloud-jobs:v2:entry-scopes',
  Scopes = 'queue:cloud-jobs:v2:scopes',
}

const SNAPSHOT_RESUME_ADVISORY_LOCK_NAMESPACE = 0x52534d45;

function isPostgresDeadlockError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (
      typeof current === 'object' &&
      current !== null &&
      'code' in current &&
      (current as { code?: unknown }).code === '40P01'
    ) {
      return true;
    }
    current =
      typeof current === 'object' && current !== null && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export class SnapshotResumeAlreadyExistsError extends Error {
  constructor(public readonly existingRunId: number) {
    super(`Snapshot resume run ${existingRunId} already exists.`);
    this.name = 'SnapshotResumeAlreadyExistsError';
  }
}

export function resolveFreshTaskComputeProvider(
  provider: string | null | undefined,
  fallback: ComputeProvider,
  taskType?: TaskPayloadKind,
  cloudEnabled?: boolean,
): ComputeProvider;
export function resolveFreshTaskComputeProvider(
  provider: string | null | undefined,
  fallback: () => Promise<ComputeProvider>,
  taskType?: TaskPayloadKind,
  cloudEnabled?: boolean,
): Promise<ComputeProvider>;
export function resolveFreshTaskComputeProvider(
  provider: string | null | undefined,
  fallback: ComputeProvider | (() => Promise<ComputeProvider>),
  taskType?: TaskPayloadKind,
  cloudEnabled = isRoomoteCloudEnabled(Env.R_CLOUD_ENABLED),
): ComputeProvider | Promise<ComputeProvider> {
  if (cloudEnabled && taskType !== TaskPayloadKind.SnapshotEnvironment) {
    return typeof fallback === 'function'
      ? Promise.resolve('roomote')
      : 'roomote';
  }
  return typeof fallback === 'function'
    ? resolveComputeProviderTarget(provider, fallback)
    : resolveComputeProviderTarget(provider, fallback);
}

export function shouldCaptureTaskCreatedEvent(
  taskType: TaskPayloadKind,
): boolean {
  return taskType !== TaskPayloadKind.SnapshotEnvironment;
}

export function shouldCaptureActivationTaskCreatedEvent(input: {
  taskType: TaskPayloadKind;
  workflow: TaskWorkflow;
  initiator: TaskInitiator;
  sourceRunId?: number | null;
  environmentDefinitionId?: string;
  verifiesEnvironmentId?: string;
}): boolean {
  return (
    input.initiator.kind === 'user' &&
    input.workflow === 'standard' &&
    input.taskType !== TaskPayloadKind.SnapshotEnvironment &&
    input.sourceRunId == null &&
    input.environmentDefinitionId == null &&
    input.verifiesEnvironmentId == null
  );
}

const REMOVE_ENTRY_SCRIPT = `
local entryId = ARGV[1]
local entryScope = redis.call('HGET', KEYS[4], entryId)

redis.call('LREM', KEYS[1], 0, entryId)
redis.call('HDEL', KEYS[3], entryId)
redis.call('HDEL', KEYS[4], entryId)

if entryScope and redis.call('HGET', KEYS[2], entryScope) == entryId then
  redis.call('HDEL', KEYS[2], entryScope)
end

return entryScope and 1 or 0
`;

const ATOMIC_ENQUEUE_SCRIPT = `
local incomingId = ARGV[1]
local incomingScope = ARGV[2]
local incomingRaw = ARGV[3]
local delayMs = tonumber(ARGV[4]) or 0
local evictedIds = {}

local existingId = redis.call('HGET', KEYS[2], incomingScope)

-- ARGV[6] names a stale id the caller verified; first-wins yields only to
-- a different (newer) pointer, so a replacement that arrived since is kept.
if ARGV[5] == '1' and existingId and existingId ~= ARGV[6] then
  return {incomingId}
end

if existingId then
  redis.call('LREM', KEYS[1], 0, existingId)

  if existingId ~= incomingId then
    table.insert(evictedIds, existingId)
    redis.call('HDEL', KEYS[3], existingId)
    redis.call('HDEL', KEYS[4], existingId)
  end
end

local existingLock = redis.call('GET', incomingScope)
local existingDelayOwner = existingId and ('delay:' .. existingId) or nil

if delayMs > 0 then
  if not existingLock or existingLock == existingDelayOwner then
    redis.call('PSETEX', incomingScope, delayMs, 'delay:' .. incomingId)
  end
elseif existingLock == existingDelayOwner then
  redis.call('DEL', incomingScope)
end

redis.call('HSET', KEYS[2], incomingScope, incomingId)
redis.call('HSET', KEYS[3], incomingId, incomingRaw)
redis.call('HSET', KEYS[4], incomingId, incomingScope)
redis.call('RPUSH', KEYS[1], incomingId)

return evictedIds
`;

const ATOMIC_DEQUEUE_SCRIPT = `
local queueLength = redis.call('LLEN', KEYS[1])
local lockTtlSeconds = tonumber(ARGV[1])

for _ = 1, queueLength do
  local entryId = redis.call('LPOP', KEYS[1])

  if entryId then
    local rawValue = redis.call('HGET', KEYS[3], entryId)
    local entryScope = redis.call('HGET', KEYS[4], entryId)

    if rawValue and entryScope then
      local acquired = redis.call(
        'SET',
        entryScope,
        entryId,
        'EX',
        lockTtlSeconds,
        'NX'
      )

      if acquired then
        redis.call('HDEL', KEYS[3], entryId)
        redis.call('HDEL', KEYS[4], entryId)

        if redis.call('HGET', KEYS[2], entryScope) == entryId then
          redis.call('HDEL', KEYS[2], entryScope)
        end

        return rawValue
      end

      redis.call('RPUSH', KEYS[1], entryId)
    else
      redis.call('HDEL', KEYS[3], entryId)
      redis.call('HDEL', KEYS[4], entryId)
    end
  end
end

return nil
`;

const RELEASE_OWNED_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end

return 0
`;

const DEQUEUE_POLL_INTERVAL_MS = 250;

const taskRunQueueEntrySchema = z.object({
  id: z.number(),
  scope: z.string(),
  availableAt: z.number().int().nonnegative().optional(),
  preserveExisting: z.boolean().optional(),
  replaceStaleId: z.number().optional(),
});

export type TaskRunQueueEntry = z.infer<typeof taskRunQueueEntrySchema>;

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (typeof error === 'string' && error.trim()) {
    return error;
  }

  return fallback;
}

async function cancelTaskRunBeforeQueue(
  taskRun: TaskRun,
  message: string,
): Promise<void> {
  const endedAt = new Date();

  const canceled = await db.transaction(async (tx) => {
    const [canceledRun] = await tx
      .update(taskRuns)
      .set({
        status: RunStatus.Canceled,
        canceledAt: endedAt,
        error: message,
      })
      .where(
        and(
          eq(taskRuns.id, taskRun.id),
          eq(taskRuns.status, RunStatus.Pending),
        ),
      )
      .returning({ id: taskRuns.id });

    if (!canceledRun) {
      return false;
    }

    await syncTaskStateFromRuns(tx, taskRun.taskId);
    return true;
  });

  if (canceled) {
    void captureTaskSettled(taskRun.id, RunStatus.Canceled);
  }
}

async function cancelEvictedTaskRuns(
  entries: TaskRunQueueEntry[],
  message: string,
): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  const canceledRuns = await db.transaction(async (tx) => {
    const endedAt = new Date();
    const canceledRuns = await tx
      .update(taskRuns)
      .set({
        status: RunStatus.Canceled,
        canceledAt: endedAt,
        error: message,
      })
      .where(
        and(
          inArray(
            taskRuns.id,
            entries.map((entry) => entry.id),
          ),
          eq(taskRuns.status, RunStatus.Pending),
        ),
      )
      .returning({ id: taskRuns.id, taskId: taskRuns.taskId });

    for (const canceledRun of canceledRuns) {
      await syncTaskStateFromRuns(tx, canceledRun.taskId);
      await markTaskStartParallelCountEndedAt(tx, {
        runId: canceledRun.id,
        endedAt,
      });
    }

    return canceledRuns;
  });

  for (const canceledRun of canceledRuns) {
    void captureTaskSettled(canceledRun.id, RunStatus.Canceled);
  }
}

async function resolveMatchedHumanActor(
  tx: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  linkedUserId: string | null,
): Promise<MatchedHumanActor | null> {
  if (!linkedUserId) {
    return null;
  }

  const githubIdentity = await findLatestGithubIdentityForUser(
    tx,
    linkedUserId,
  );

  return {
    userId: linkedUserId,
    githubLogin: githubIdentity.githubLogin,
    githubUserId: githubIdentity.githubUserId,
  };
}

type ResolvedHarnessSelection = {
  harness: CodingHarness;
  deploymentTaskModelSettings?:
    | import('@roomote/types').TaskModelSettings
    | null;
  deploymentCodeReviewModelId?: string | null;
  deploymentCodeReviewReasoningEffort?:
    | import('@roomote/types').ReasoningEffort
    | null;
  deploymentCodingReasoningEffort?:
    | import('@roomote/types').ReasoningEffort
    | null;
};

const DEFAULT_DEPLOYMENT_ID = 'default';

export class DeploymentReadOnlyError extends Error {
  readonly code = 'deployment_read_only';

  constructor() {
    super(MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE);
    this.name = 'DeploymentReadOnlyError';
  }
}

async function assertDeploymentIsActive(): Promise<void> {
  const deployment = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: {
      metadata: true,
    },
  });

  if (isRoomoteDeploymentDisabled(deployment?.metadata)) {
    throw new Error('Cannot create task run for disabled deployment.');
  }

  if (isManagedDeploymentReadOnly(deployment?.metadata)) {
    throw new DeploymentReadOnlyError();
  }
}

function resolveCodeReviewModelId(
  persistedConfig: import('@roomote/types').DeploymentModelConfig,
): string | null {
  const envCodeReviewModel = isConfiguredEnvValue(
    process.env.R_CODE_REVIEW_MODEL,
  )
    ? process.env.R_CODE_REVIEW_MODEL!.trim()
    : null;

  return envCodeReviewModel ?? persistedConfig.roomoteCodeReviewModel;
}

function resolveCodingReasoningEffort(
  persistedConfig: import('@roomote/types').DeploymentModelConfig,
): import('@roomote/types').ReasoningEffort | null {
  const envEffort = process.env.R_MODEL_REASONING_EFFORT?.trim();

  return isReasoningEffort(envEffort)
    ? envEffort
    : persistedConfig.roomoteModelReasoningEffort;
}

function resolveCodeReviewReasoningEffort(
  persistedConfig: import('@roomote/types').DeploymentModelConfig,
): import('@roomote/types').ReasoningEffort | null {
  const envEffort = process.env.R_CODE_REVIEW_MODEL_REASONING_EFFORT?.trim();

  return isReasoningEffort(envEffort)
    ? envEffort
    : persistedConfig.roomoteCodeReviewModelReasoningEffort;
}

async function resolveRequestedHarness(
  task: TaskSpec,
): Promise<ResolvedHarnessSelection> {
  const deployment = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: {
      taskModelSettings: true,
      runtimeModelConfig: true,
    },
  });
  const deploymentModelConfig = normalizeDeploymentModelConfig(
    deployment?.runtimeModelConfig,
  );

  return {
    harness: task.harness ?? DEFAULT_LAUNCH_CODING_HARNESS,
    deploymentTaskModelSettings: deployment?.taskModelSettings ?? null,
    deploymentCodeReviewModelId: resolveCodeReviewModelId(
      deploymentModelConfig,
    ),
    deploymentCodeReviewReasoningEffort: resolveCodeReviewReasoningEffort(
      deploymentModelConfig,
    ),
    deploymentCodingReasoningEffort: resolveCodingReasoningEffort(
      deploymentModelConfig,
    ),
  };
}

function getInitialTaskPrompt(task: TaskSpec): string | undefined {
  switch (task.type) {
    case TaskPayloadKind.StandardTask:
    case TaskPayloadKind.Scan:
    case TaskPayloadKind.McpRecommendations:
      return task.payload.description;
    case TaskPayloadKind.SlackAppMention:
      return task.payload.text;
    case TaskPayloadKind.LinearAgentSession:
      return (
        task.payload.commentBody ||
        task.payload.issueDescription ||
        task.payload.issueTitle
      );
    default:
      return undefined;
  }
}

function getRequestedWorkKindBootstrapSkill(
  task: TaskSpec,
): 'explain-repo-code' | 'plan-repo-implementation' | undefined {
  if (task.type !== TaskPayloadKind.StandardTask) {
    return undefined;
  }

  return task.payload.bootstrap?.skill;
}

export class TaskRunQueue {
  private redis: Redis;
  private readonly timeout: number;

  constructor({ redis, timeout = 10 }: { redis: Redis; timeout?: number }) {
    this.redis = redis;
    this.timeout = timeout;

    if (timeout < 1 || timeout > 30) {
      throw new Error('Timeout must be between 1 and 30 seconds.');
    }
  }

  public async enqueue(entry: TaskRunQueueEntry): Promise<TaskRunQueueEntry[]> {
    const evictedEntries: TaskRunQueueEntry[] = [];

    const result = await this.redis.eval(
      ATOMIC_ENQUEUE_SCRIPT,
      4,
      TaskRunQueueKeys.Queue,
      TaskRunQueueKeys.Scopes,
      TaskRunQueueKeys.Entries,
      TaskRunQueueKeys.EntryScopes,
      entry.id.toString(),
      entry.scope,
      JSON.stringify({ ...entry, replaceStaleId: undefined }),
      Math.max(0, (entry.availableAt ?? 0) - Date.now()).toString(),
      entry.preserveExisting ? '1' : '0',
      entry.replaceStaleId?.toString() ?? '',
    );

    if (!Array.isArray(result)) {
      throw new Error('Atomic queue enqueue returned an invalid result.');
    }

    for (const evictedId of result) {
      evictedEntries.push({ id: Number(evictedId), scope: entry.scope });
    }

    return evictedEntries;
  }

  public async dequeue(blocking = true): Promise<TaskRunQueueEntry | null> {
    const deadline = Date.now() + this.timeout * 1000;

    do {
      const rawValue = await this.redis.eval(
        ATOMIC_DEQUEUE_SCRIPT,
        4,
        TaskRunQueueKeys.Queue,
        TaskRunQueueKeys.Scopes,
        TaskRunQueueKeys.Entries,
        TaskRunQueueKeys.EntryScopes,
        Math.ceil(TASK_TIMEOUT_MS / 1000).toString(),
      );

      if (!rawValue) {
        if (!blocking || Date.now() >= deadline) {
          return null;
        }

        await new Promise((resolve) =>
          setTimeout(resolve, DEQUEUE_POLL_INTERVAL_MS),
        );
        continue;
      }

      try {
        const entry = taskRunQueueEntrySchema.parse(
          JSON.parse(String(rawValue)),
        );
        console.log(`[TaskRunQueue] acquired lock for ${entry.scope}`);
        return entry;
      } catch {
        continue;
      }
    } while (blocking && Date.now() < deadline);

    return null;
  }

  public async getScopeEntryId(scope: string): Promise<number | null> {
    const id = await this.redis.hget(TaskRunQueueKeys.Scopes, scope);
    return id ? Number(id) : null;
  }

  public async removeEntry(id: number): Promise<boolean> {
    const result = await this.redis.eval(
      REMOVE_ENTRY_SCRIPT,
      4,
      TaskRunQueueKeys.Queue,
      TaskRunQueueKeys.Scopes,
      TaskRunQueueKeys.Entries,
      TaskRunQueueKeys.EntryScopes,
      id.toString(),
    );
    return result === 1;
  }

  public async releaseLock(scope: string, ownerId: number): Promise<boolean> {
    const result = await this.redis.eval(
      RELEASE_OWNED_LOCK_SCRIPT,
      1,
      scope,
      ownerId.toString(),
    );
    return result === 1;
  }

  public async isLocked(scope: string): Promise<boolean> {
    const result = await this.redis.get(scope);
    return result !== null;
  }

  public async getLockTTL(scope: string): Promise<number> {
    const ttl = await this.redis.ttl(scope);
    return ttl;
  }

  static queue: TaskRunQueue | null = null;

  static getInstance(): TaskRunQueue {
    if (!TaskRunQueue.queue) {
      TaskRunQueue.queue = new TaskRunQueue({ redis: getRedis() });
    }

    return TaskRunQueue.queue;
  }
}

export class TaskRunQueueEnqueueError extends Error {
  public readonly runId: number;
  public readonly taskId: string;
  public readonly originalError: unknown;

  constructor(params: {
    runId: number;
    taskId: string;
    originalError: unknown;
  }) {
    super(
      `Failed to enqueue task run ${params.runId}: ${getErrorMessage(
        params.originalError,
        'Unknown queue error',
      )}`,
    );
    this.name = 'TaskRunQueueEnqueueError';
    this.runId = params.runId;
    this.taskId = params.taskId;
    this.originalError = params.originalError;
  }
}

type EnvironmentMatch = { id: string; isPrimary: boolean; repoCount: number };

async function findMatchingEnvironments(
  repoFullName: string,
): Promise<EnvironmentMatch[]> {
  const envs = await db.query.environments.findMany({
    where: eq(environments.isEval, false),
    columns: { id: true, config: true },
  });

  const matches: EnvironmentMatch[] = [];

  for (const env of envs) {
    const repos = env.config?.repositories ?? [];

    const index = repos.findIndex(
      (r) => r.repository.toLowerCase() === repoFullName.toLowerCase(),
    );

    if (index >= 0) {
      matches.push({
        id: env.id,
        isPrimary: index === 0,
        repoCount: repos.length,
      });
    }
  }

  return matches;
}

async function findLineageEnvironmentForPr({
  repoFullName,
  prNumber,
  candidateEnvironmentIds,
  sourceControlProvider = 'github',
}: {
  repoFullName: string;
  prNumber: number;
  candidateEnvironmentIds: string[];
  sourceControlProvider?: SourceControlProvider;
}): Promise<string | undefined> {
  if (candidateEnvironmentIds.length === 0) {
    return undefined;
  }

  const rows = await db
    .select({
      environmentId: sql<string>`${taskRuns.payload}->>'environmentId'`,
    })
    .from(taskPullRequests)
    .innerJoin(tasks, eq(tasks.id, taskPullRequests.taskId))
    .innerJoin(taskRuns, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        eq(taskPullRequests.sourceControlProvider, sourceControlProvider),
        eq(taskPullRequests.repository, repoFullName),
        eq(taskPullRequests.prNumber, prNumber),
        eq(tasks.workflow, 'standard'),
        sql`${taskRuns.payload}->>'environmentId' IS NOT NULL`,
      ),
    )
    .orderBy(desc(taskPullRequests.detectedAt), desc(taskRuns.createdAt));

  const candidateSet = new Set(candidateEnvironmentIds);

  return rows.find(({ environmentId }) => candidateSet.has(environmentId))
    ?.environmentId;
}

async function findHistoricalEnvironmentForRepo({
  repoFullName,
  candidateEnvironmentIds,
  sourceControlProvider = 'github',
}: {
  repoFullName: string;
  candidateEnvironmentIds: string[];
  sourceControlProvider?: SourceControlProvider;
}): Promise<string | undefined> {
  if (candidateEnvironmentIds.length === 0) {
    return undefined;
  }

  const payloadRepo = sql<string>`${taskRuns.payload}->>'repo'`;

  const rows = await db
    .select({
      environmentId: sql<string>`${taskRuns.payload}->>'environmentId'`,
      createdAt: taskRuns.createdAt,
    })
    .from(taskRuns)
    .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
    .where(
      and(
        eq(tasks.workflow, 'standard'),
        inArray(
          sql<string>`${taskRuns.payload}->>'environmentId'`,
          candidateEnvironmentIds,
        ),
        sql`(
          ${payloadRepo} = ${repoFullName}
          OR EXISTS (
            SELECT 1
            FROM ${taskPullRequests}
            WHERE ${taskPullRequests.taskId} = ${taskRuns.taskId}
              AND ${taskPullRequests.sourceControlProvider} = ${sourceControlProvider}
              AND ${taskPullRequests.repository} = ${repoFullName}
          )
        )`,
      ),
    );

  const counts = new Map<string, { count: number; lastUsedAt: number }>();

  for (const { environmentId, createdAt } of rows) {
    const current = counts.get(environmentId) ?? {
      count: 0,
      lastUsedAt: 0,
    };

    current.count += 1;
    current.lastUsedAt = Math.max(current.lastUsedAt, createdAt.getTime());
    counts.set(environmentId, current);
  }

  let best: { id: string; count: number; lastUsedAt: number } | undefined;

  for (const [id, stats] of counts) {
    if (
      !best ||
      stats.count > best.count ||
      (stats.count === best.count && stats.lastUsedAt > best.lastUsedAt)
    ) {
      best = { id, ...stats };
    }
  }

  return best?.id;
}

export async function findEnvironmentForRepo(
  repoFullName: string,
  prNumber?: number,
  sourceControlProvider?: SourceControlProvider,
): Promise<string | undefined> {
  const matches = await findMatchingEnvironments(repoFullName);

  if (matches.length === 0) return undefined;

  if (matches.length === 1) {
    return matches[0]!.id;
  }

  if (prNumber !== undefined) {
    const candidateEnvironmentIds = matches.map(({ id }) => id);

    const lineageEnvironmentId = await findLineageEnvironmentForPr({
      repoFullName,
      prNumber,
      candidateEnvironmentIds,
      sourceControlProvider,
    });

    if (lineageEnvironmentId) {
      return lineageEnvironmentId;
    }

    const historicalEnvironmentId = await findHistoricalEnvironmentForRepo({
      repoFullName,
      candidateEnvironmentIds,
      sourceControlProvider,
    });

    if (historicalEnvironmentId) {
      return historicalEnvironmentId;
    }
  }

  matches.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) {
      return a.isPrimary ? -1 : 1;
    }

    return a.repoCount - b.repoCount;
  });

  return matches[0]!.id;
}

export interface EnqueueTaskOptions {
  launchClass?: RunLaunchClass;
  skipInitialActingUser?: boolean;
  enqueue?: boolean;
  initialStatus?: RunStatus.Pending | RunStatus.Dequeued;
  initialTaskPhase?: TaskPhase;
  initialError?: string | null;
  skipEarlyTitleGeneration?: boolean;
  onEarlyTitleGenerated?: (input: {
    taskRun: TaskRun;
    title: string;
  }) => Promise<void> | void;
  afterCreateInTransaction?: (
    tx: DatabaseTransaction,
    taskRun: TaskRun,
  ) => Promise<void>;
  beforeEnqueue?: (taskRun: TaskRun) => Promise<void>;
  queueAvailableAt?: number;
}

export type TaskChannelBindings = {
  slackChannelId?: string | null;
  slackThreadTs?: string | null;
  linearSessionId?: string | null;
  linearIssueId?: string | null;
  linearOrganizationId?: string | null;
};

export async function persistEarlyGeneratedTaskTitle(input: {
  taskId: string;
  generatedTitle: string;
  lockFirstMessageCheckpoint?: boolean;
}): Promise<boolean> {
  if (isFallbackTaskTitle(input.generatedTitle)) {
    return false;
  }
  const lockFirstMessageCheckpoint = input.lockFirstMessageCheckpoint !== false;
  const [updatedTask] = await db
    .update(tasks)
    .set({
      ...(lockFirstMessageCheckpoint ? { llmTitleCheckpoint: 1 } : {}),
      updatedAt: new Date(),
      title: input.generatedTitle,
    })
    .where(
      and(
        eq(tasks.id, input.taskId),
        isNull(tasks.titleEditedByUserAt),
        lt(tasks.llmTitleCheckpoint, 1),
      ),
    )
    .returning({ id: tasks.id });

  return Boolean(updatedTask);
}

export type TaskPrLinkage = {
  provider: SourceControlProvider;
  host?: string | null;
  repositoryId?: string | null;
  repository: string;
  prNumber: number;
  prUrl: string;
  prTitle?: string | null;
  prSha?: string | null;
  prBaseRef?: string | null;
  prBaseSha?: string | null;
  githubReactionId?: number | null;
  githubCheckRunId?: number | null;
  githubReviewCommentId?: number | null;
};

type FreshTask = Exclude<
  TaskSpec,
  { type: typeof TaskPayloadKind.SnapshotResume }
>;

export type FreshTaskLaunch = {
  task: FreshTask;
  existingTaskId?: string;
  title?: string;
  initiator: TaskInitiator;
  workflow: TaskWorkflow;
  surface: TaskSurface;
  trigger: TaskTrigger;
  visibility?: TaskVisibility;
  privacy?: 'shared' | 'private';
  channels?: TaskChannelBindings;
  prLinkage?: TaskPrLinkage;
  actingUserId?: never;
};

export type ResumeTaskLaunch = {
  task: SnapshotResumeTask;
  actingUserId?: string | null;
  initiator?: never;
  workflow?: never;
  surface?: never;
  trigger?: never;
  visibility?: never;
  channels?: never;
  prLinkage?: never;
};

export type EnqueueTaskInput = FreshTaskLaunch | ResumeTaskLaunch;

const PR_LINKAGE_REQUIRED_WORKFLOWS: ReadonlySet<TaskWorkflow> = new Set([
  'pr_review',
  'pr_conflict_resolve',
]);

const PR_SCOPED_PAYLOAD_KINDS: ReadonlySet<TaskPayloadKind> = new Set([
  TaskPayloadKind.GithubPrReview,
  TaskPayloadKind.GithubPrReviewSync,
]);

export const PR_REVIEW_SYNC_DEBOUNCE_MS = 5_000;

export function resolvePrReviewQueuePolicy({
  payloadKind,
  sourceControlProvider = 'github',
  now = Date.now(),
}: {
  payloadKind: TaskPayloadKind;
  sourceControlProvider?: SourceControlProvider;
  now?: number;
}): Pick<TaskRunQueueEntry, 'availableAt' | 'preserveExisting'> {
  const shouldDebounce =
    payloadKind === TaskPayloadKind.GithubPrReviewSync &&
    sourceControlProvider === 'github';

  return shouldDebounce
    ? {
        availableAt: now + PR_REVIEW_SYNC_DEBOUNCE_MS,
        preserveExisting: true,
      }
    : {};
}

export function resolveQueueScope(params: {
  workflow: TaskWorkflow;
  payloadKind: TaskPayloadKind;
  prLinkage?: TaskPrLinkage | null;
}): string {
  if (
    params.workflow === 'pr_review' &&
    params.prLinkage &&
    PR_SCOPED_PAYLOAD_KINDS.has(params.payloadKind)
  ) {
    return `${params.prLinkage.repository}:${params.prLinkage.prNumber}`;
  }

  return randomUUID();
}

function getRunLockScope(taskRun: TaskRun): string | null {
  if (taskRun.queueScope) {
    return taskRun.queueScope;
  }

  if (PR_SCOPED_PAYLOAD_KINDS.has(taskRun.payloadKind)) {
    const payload = taskRun.payload as { repo?: string; prNumber?: number };

    if (payload.repo && typeof payload.prNumber === 'number') {
      return `${payload.repo}:${payload.prNumber}`;
    }
  }

  return null;
}

type TaskInitiatorColumns = {
  initiatorKind: 'user' | 'automation';
  initiatorUserId: string | null;
  initiatorAutomation: BackgroundAutomationKey | null;
  actorExternalId: string | null;
  actorDisplayName: string | null;
};

function resolveInitiatorColumns(
  initiator: TaskInitiator,
): TaskInitiatorColumns {
  if (initiator.kind === 'automation') {
    return {
      initiatorKind: 'automation',
      initiatorUserId: null,
      initiatorAutomation: initiator.key,
      actorExternalId: initiator.actor?.externalId ?? null,
      actorDisplayName: initiator.actor?.displayName ?? null,
    };
  }

  if ('userId' in initiator) {
    return {
      initiatorKind: 'user',
      initiatorUserId: initiator.userId,
      initiatorAutomation: null,
      actorExternalId: null,
      actorDisplayName: null,
    };
  }

  return {
    initiatorKind: 'user',
    initiatorUserId: initiator.matchedUserId ?? null,
    initiatorAutomation: null,
    actorExternalId: initiator.externalId,
    actorDisplayName: initiator.displayName ?? null,
  };
}

async function assertUserIsNotDeleted(userId: string | null): Promise<void> {
  if (!userId) {
    return;
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { deletedAt: true },
  });

  if (user?.deletedAt) {
    throw new Error('Cannot create task run for deleted user.');
  }
}

type EnvironmentContext = {
  initialPaths: Record<string, string> | undefined;
};

async function resolveEnvironmentContext(
  task: TaskSpec,
): Promise<EnvironmentContext> {
  let initialPaths: Record<string, string> | undefined;

  if (!task.payload.environmentId) {
    return { initialPaths };
  }

  const environment = await db.query.environments.findFirst({
    where: eq(environments.id, task.payload.environmentId),
    columns: {
      id: true,
      config: true,
    },
  });

  if (!environment) {
    throw new Error('Selected environment was not found.');
  }

  const primaryPort = getPrimaryPortFromConfig(environment.config.ports);
  if (!task.payload.port && primaryPort) {
    task.payload.port = primaryPort.port;
  }

  if (environment.config.ports) {
    const paths = Object.fromEntries(
      environment.config.ports
        .filter((port) => Boolean(port.initial_path))
        .map((port) => [port.name.toUpperCase(), port.initial_path!]),
    );

    if (Object.keys(paths).length > 0) {
      initialPaths = paths;
    }
  }

  return { initialPaths };
}

async function pushRunOntoQueue(params: {
  taskRun: TaskRun;
  scope: string;
  options: EnqueueTaskOptions;
}): Promise<void> {
  const { taskRun, scope, options } = params;

  if (options.enqueue === false) {
    return;
  }

  if (options.beforeEnqueue) {
    try {
      await options.beforeEnqueue(taskRun);
    } catch (error) {
      const message = getErrorMessage(error, 'Failed before task run enqueue');

      try {
        await cancelTaskRunBeforeQueue(taskRun, message);
      } catch (cancelError) {
        throw new AggregateError(
          [error, cancelError],
          `beforeEnqueue and cancellation both failed for task run ${taskRun.id}`,
        );
      }

      throw error;
    }
  }

  try {
    await db
      .update(taskRuns)
      .set({ queueScope: scope })
      .where(eq(taskRuns.id, taskRun.id));

    const sourceControlProvider =
      'sourceControlProvider' in taskRun.payload
        ? taskRun.payload.sourceControlProvider
        : undefined;
    const queuePolicy = resolvePrReviewQueuePolicy({
      payloadKind: taskRun.payloadKind,
      sourceControlProvider,
    });
    const queue = TaskRunQueue.getInstance();
    const entry: TaskRunQueueEntry = {
      id: taskRun.id,
      scope,
      ...queuePolicy,
      ...(options.queueAvailableAt !== undefined
        ? { availableAt: options.queueAvailableAt }
        : {}),
    };
    let evictedEntries = await queue.enqueue(entry);

    if (evictedEntries.some((evicted) => evicted.id === taskRun.id)) {
      const existingId = await queue.getScopeEntryId(scope);
      const existingRun =
        existingId !== null && existingId !== taskRun.id
          ? await db.query.taskRuns.findFirst({
              where: eq(taskRuns.id, existingId),
              columns: { status: true },
            })
          : undefined;

      const incomingRun = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, taskRun.id),
        columns: { status: true },
      });

      if (
        existingRun?.status === RunStatus.Pending ||
        incomingRun?.status !== RunStatus.Pending
      ) {
        await cancelEvictedTaskRuns(
          [{ id: taskRun.id, scope }],
          'Another run for the same work is already queued.',
        );
        return;
      }

      evictedEntries = await queue.enqueue({
        ...entry,
        ...(existingId !== null ? { replaceStaleId: existingId } : {}),
      });

      if (evictedEntries.some((evicted) => evicted.id === taskRun.id)) {
        await cancelEvictedTaskRuns(
          [{ id: taskRun.id, scope }],
          'Another run for the same work is already queued.',
        );
        return;
      }
    }

    await cancelEvictedTaskRuns(
      evictedEntries,
      'Superseded by a newer task run.',
    );
  } catch (error) {
    let originalError = error;

    try {
      await cancelTaskRunBeforeQueue(
        taskRun,
        getErrorMessage(error, 'Failed to enqueue task run'),
      );
    } catch (cancelError) {
      originalError = new AggregateError(
        [error, cancelError],
        `Queue enqueue and cancellation both failed for task run ${taskRun.id}`,
      );
    }

    throw new TaskRunQueueEnqueueError({
      runId: taskRun.id,
      taskId: taskRun.taskId,
      originalError,
    });
  }

  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM task_runs WHERE id = ${taskRun.id} FOR UPDATE`,
      );

      const persistedRun = await tx.query.taskRuns.findFirst({
        where: eq(taskRuns.id, taskRun.id),
        columns: {
          status: true,
          canceledAt: true,
          completedAt: true,
        },
      });

      if (
        !persistedRun ||
        persistedRun.status === RunStatus.Canceled ||
        persistedRun.canceledAt !== null ||
        persistedRun.completedAt !== null
      ) {
        return;
      }

      await recordTaskStartParallelCount(tx, {
        runId: taskRun.id,
        payloadKind: taskRun.payloadKind,
        taskId: taskRun.taskId,
        startedAt: new Date(),
      });
    });
  } catch (loggingError) {
    console.warn(
      `[enqueueTask] Failed to record task-start parallel count for run ${taskRun.id}: ${
        loggingError instanceof Error
          ? loggingError.message
          : String(loggingError)
      }`,
    );
  }
}

export async function queuePersistedTaskRun(taskRun: TaskRun): Promise<void> {
  await assertDeploymentIsActive();

  await pushRunOntoQueue({
    taskRun,
    scope: taskRun.queueScope ?? randomUUID(),
    options: {},
  });
}

export async function enqueueTask(
  input: EnqueueTaskInput,
  options: EnqueueTaskOptions = {},
): Promise<TaskRun> {
  const chatInitiationOrder = createChatInitiationOrder();
  await assertDeploymentIsActive();

  if (input.task.type === TaskPayloadKind.SnapshotResume) {
    return enqueueSnapshotResume(input as ResumeTaskLaunch, options);
  }

  return enqueueFreshLaunch(
    withAutomationScanReplyPolicy(input as FreshTaskLaunch),
    options,
    chatInitiationOrder,
  );
}

async function inheritSourceCommunicationMetadata(
  task: FreshTask,
): Promise<void> {
  const sourceRunId = task.communicationContextSourceRunId;
  if (!sourceRunId) return;

  const sourceRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, sourceRunId),
    columns: { payload: true },
    with: {
      task: {
        columns: { slackChannelId: true, slackThreadTs: true },
      },
    },
  });

  if (!sourceRun) return;

  const payload = task.payload as Record<string, unknown>;

  if (payload.communicationProvider != null) return;

  populateCommunicationMetadata(payload, {
    sourcePayload: sourceRun.payload,
    channelId: sourceRun.task?.slackChannelId,
    threadId: sourceRun.task?.slackThreadTs,
  });

  if (payload.communicationProvider == null && sourceRun.task?.slackChannelId) {
    payload.communicationProvider = 'slack';
  }

  if (payload.communicationProvider != null) {
    payload.communicationContextInherited = true;
  }
}

async function enqueueFreshLaunch(
  input: FreshTaskLaunch,
  options: EnqueueTaskOptions,
  chatInitiationOrder: ReturnType<typeof createChatInitiationOrder>,
): Promise<TaskRun> {
  const { task, initiator, workflow, surface, trigger } = input;
  const visibility: TaskVisibility = input.visibility ?? 'visible';
  const privacy = input.privacy ?? 'shared';
  const linkedUserId = getTaskInitiatorLinkedUserId(initiator);
  await assertUserIsNotDeleted(linkedUserId);
  if (privacy === 'private' && (!linkedUserId || surface !== 'web')) {
    throw new Error('Private tasks require a linked user on the web surface.');
  }

  const requestedExistingTask = input.existingTaskId
    ? await db.query.tasks.findFirst({
        where: and(eq(tasks.id, input.existingTaskId), isNull(tasks.deletedAt)),
        columns: {
          id: true,
          workflow: true,
          harness: true,
        },
      })
    : null;

  if (input.existingTaskId && !requestedExistingTask) {
    throw new Error(`Task ${input.existingTaskId} was not found.`);
  }

  if (requestedExistingTask && workflow !== 'pr_review') {
    throw new Error('Only PR review launches can reuse an existing task.');
  }

  if (requestedExistingTask && requestedExistingTask.workflow !== workflow) {
    throw new Error(
      `Task ${requestedExistingTask.id} uses workflow '${requestedExistingTask.workflow}', not '${workflow}'.`,
    );
  }

  await inheritSourceCommunicationMetadata(task);

  if (PR_LINKAGE_REQUIRED_WORKFLOWS.has(workflow) && !input.prLinkage) {
    throw new Error(
      `A '${workflow}' launch requires prLinkage so the pull request row can be created with the task.`,
    );
  }

  const PR_TASK_TYPES = new Set<TaskPayloadKind>([
    TaskPayloadKind.GithubPrReview,
    TaskPayloadKind.GithubPrReviewSync,
    TaskPayloadKind.GithubPrReviewFollowUp,
  ]);
  const workspace = resolveTaskWorkspace(task.payload);

  await stampWorkspaceSourceControlProviders(task.payload, workspace);

  if (
    PR_TASK_TYPES.has(task.type) &&
    !task.payload.environmentId &&
    workspace.type === 'repository'
  ) {
    const envId = await findEnvironmentForRepo(
      workspace.repo,
      'prNumber' in task.payload ? task.payload.prNumber : undefined,
    );

    if (envId) {
      task.payload.environmentId = envId;
      await stampWorkspaceSourceControlProviders(task.payload, {
        type: 'environment',
        environmentId: envId,
      });

      console.log(
        `[enqueueTask] Auto-resolved environment ${envId} for ${workspace.repo}`,
      );
    }
  }

  const { initialPaths } = await resolveEnvironmentContext(task);

  const resolvedHarness = await resolveRequestedHarness(task);
  const targetHarness =
    requestedExistingTask?.harness ?? resolvedHarness.harness;
  const { task: taskWithHarnessOverrides, model: effectiveTaskModel } =
    resolveEffectiveHarnessModelState({
      task,
      targetHarness,
      isSnapshotResume: false,
      sourceRunHarnessModelOverrides: undefined,
      deploymentTaskModelSettings: resolvedHarness.deploymentTaskModelSettings,
      deploymentCodeReviewModelId:
        resolvedHarness.deploymentCodeReviewModelId ?? null,
      deploymentCodeReviewReasoningEffort:
        resolvedHarness.deploymentCodeReviewReasoningEffort ?? null,
      deploymentCodingReasoningEffort:
        resolvedHarness.deploymentCodingReasoningEffort ?? null,
    });

  const repositoryName = taskWithHarnessOverrides.payload.repo || null;
  const resolvedTaskPolicy = resolveTaskRuntimePolicy({
    taskType: taskWithHarnessOverrides.type,
    launchClass:
      options.launchClass ??
      (initiator.kind === 'automation' ? 'automation' : undefined),
    appEnv: Env.APP_ENV ?? 'development',
    defaultKeepaliveMs: DEFAULT_KEEPALIVE_MS,
    delegatedKeepaliveMs: DEFAULT_DELEGATED_KEEPALIVE_MS,
    sandboxTimeoutMs: TASK_TIMEOUT_MS,
  });
  const keepaliveMs = resolvedTaskPolicy.keepaliveMs;
  const nowTs = Math.floor(Date.now() / 1000);

  const explicitTitle = input.title?.trim() || null;
  const title =
    explicitTitle ??
    generateTaskRunTitle(
      taskWithHarnessOverrides,
      10_000,
      'description' in taskWithHarnessOverrides.payload &&
        taskWithHarnessOverrides.payload.description
        ? taskWithHarnessOverrides.payload.description
        : null,
    );
  const titleIsLocked =
    explicitTitle !== null ||
    hasDeterministicTaskRunTitle(taskWithHarnessOverrides.type);
  const targetComputeProvider = await resolveFreshTaskComputeProvider(
    task.computeProvider,
    resolveDefaultComputeProvider,
    task.type,
  );

  const requestedWorkKindDecision =
    task.requestedWorkKindDecision ??
    (await resolveRequestedWorkKindDecision({
      prompt: getInitialTaskPrompt(task),
      bootstrapSkill: getRequestedWorkKindBootstrapSkill(task),
      userId: linkedUserId,
    }));

  const initiatorColumns = resolveInitiatorColumns(initiator);

  if (initiator.kind === 'automation') {
    await ensureAutomationRowsOnce();
  }

  const initialPrompt = getInitialTaskPrompt(task) ?? null;
  const externalGithubIdentity = {
    githubLogin: 'githubLogin' in task ? task.githubLogin : null,
    githubUserId: 'githubUserId' in task ? task.githubUserId : null,
  };

  const fastParent = getFastAgentParentFromPayload(
    taskWithHarnessOverrides.payload,
  );
  const fastAgentSessionId =
    taskWithHarnessOverrides.payload.fastAgentSessionId ??
    fastParent?.sessionId ??
    null;
  const launchIdempotencyKey =
    taskWithHarnessOverrides.payload.launchIdempotencyKey;

  const runPersistTransaction = () =>
    db.transaction(async (tx) => {
      let replayedCanceledLaunch = false;
      if (fastAgentSessionId) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`fast-parent-launch:${fastAgentSessionId}`}, 0))`,
        );
      }
      if (launchIdempotencyKey) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`task-launch:${launchIdempotencyKey}`}, 0))`,
        );
        const [existingRun] = await tx
          .select()
          .from(taskRuns)
          .where(
            and(
              sql`${taskRuns.payload}->>'launchIdempotencyKey' = ${launchIdempotencyKey}`,
              isNull(taskRuns.canceledAt),
            ),
          )
          .limit(1)
          .for('update');
        if (existingRun) {
          const existingFastParent = getFastAgentParentFromPayload(
            existingRun.payload,
          );
          const existingFastAgentSessionId =
            existingRun.fastAgentSessionId ?? existingFastParent?.sessionId;
          if (
            fastAgentSessionId &&
            existingFastAgentSessionId !== fastAgentSessionId
          ) {
            throw new Error(
              'Launch idempotency key is already attached to another session.',
            );
          }
          if (fastAgentSessionId) {
            const [existingSession] = await tx
              .select({ fastConversationId: sessions.fastConversationId })
              .from(sessionTasks)
              .innerJoin(sessions, eq(sessionTasks.sessionId, sessions.id))
              .where(eq(sessionTasks.taskId, existingRun.taskId))
              .limit(1);
            if (
              existingSession &&
              existingSession.fastConversationId !== fastAgentSessionId
            ) {
              throw new Error(
                'Launch idempotency key is already attached to another session.',
              );
            }
          }
          await ensureSessionForTask(tx, {
            taskId: existingRun.taskId,
            fastConversationId: fastAgentSessionId,
            origin: fastAgentSessionId ? 'fast_delegation' : 'direct_launch',
            existingTaskReused: true,
          });
          return {
            taskRun: existingRun,
            createdRun: false,
            reusedTask: true,
            replayedCanceledLaunch: false,
          };
        }
        const [canceledRun] = await tx
          .select({ id: taskRuns.id })
          .from(taskRuns)
          .where(
            and(
              sql`${taskRuns.payload}->>'launchIdempotencyKey' = ${launchIdempotencyKey}`,
              isNotNull(taskRuns.canceledAt),
            ),
          )
          .orderBy(desc(taskRuns.id))
          .limit(1)
          .for('update');
        replayedCanceledLaunch = Boolean(canceledRun);
      }
      const chatgptConnected = effectiveTaskModel.startsWith('openai/')
        ? await isChatGptSubscriptionConnected(tx)
        : false;
      const modelProvider =
        getDisplayModelProviderId(effectiveTaskModel, {
          chatgptConnected,
        }) ?? DEFAULT_STANDARD_TASK_MODEL_PROVIDER;

      const matchedHumanActor = await resolveMatchedHumanActor(
        tx,
        linkedUserId,
      );
      const commitAuthor = evaluateCommitAuthor({
        initiator,
        matchedHumanActor,
        externalGithubIdentity,
      });

      let existingTask = requestedExistingTask;

      if (workflow === 'pr_review' && input.prLinkage?.provider === 'github') {
        const canonicalKey = `${input.prLinkage.provider}:${input.prLinkage.repository}:${input.prLinkage.prNumber}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${canonicalKey}, 0))`,
        );

        const [canonicalTask] = await tx
          .select({
            id: tasks.id,
            workflow: tasks.workflow,
            harness: tasks.harness,
          })
          .from(tasks)
          .innerJoin(taskPullRequests, eq(taskPullRequests.taskId, tasks.id))
          .where(
            and(
              eq(tasks.workflow, 'pr_review'),
              eq(
                taskPullRequests.sourceControlProvider,
                input.prLinkage.provider,
              ),
              eq(taskPullRequests.repository, input.prLinkage.repository),
              eq(taskPullRequests.prNumber, input.prLinkage.prNumber),
              isNull(tasks.deletedAt),
            ),
          )
          .orderBy(desc(tasks.createdAt))
          .limit(1);

        if (
          requestedExistingTask &&
          canonicalTask &&
          requestedExistingTask.id !== canonicalTask.id
        ) {
          throw new Error(
            `Task ${requestedExistingTask.id} is not the canonical review task for ${canonicalKey}.`,
          );
        }

        existingTask = canonicalTask ?? requestedExistingTask;
      }

      let taskId: string;

      if (existingTask) {
        await tx.execute(
          sql`SELECT id FROM tasks WHERE id = ${existingTask.id} FOR UPDATE`,
        );

        const existingLinkage = await tx.query.taskPullRequests.findFirst({
          where: and(
            eq(taskPullRequests.taskId, existingTask.id),
            eq(
              taskPullRequests.sourceControlProvider,
              input.prLinkage!.provider,
            ),
            eq(taskPullRequests.repository, input.prLinkage!.repository),
            eq(taskPullRequests.prNumber, input.prLinkage!.prNumber),
          ),
          columns: { taskId: true },
        });

        if (!existingLinkage) {
          throw new Error(
            `Task ${existingTask.id} is not linked to ${input.prLinkage!.provider}:${input.prLinkage!.repository}#${input.prLinkage!.prNumber}.`,
          );
        }

        const activeRun = await tx.query.taskRuns.findFirst({
          where: and(
            eq(taskRuns.taskId, existingTask.id),
            inArray(taskRuns.status, [...activeRunStatuses]),
          ),
        });

        if (activeRun) {
          await ensureSessionForTask(tx, {
            taskId: existingTask.id,
            fastConversationId:
              getFastAgentParentFromPayload(taskWithHarnessOverrides.payload)
                ?.sessionId ?? null,
            origin: 'follow_up',
            existingTaskReused: true,
          });
          return {
            taskRun: activeRun,
            createdRun: false,
            reusedTask: true,
            replayedCanceledLaunch: false,
          };
        }

        taskId = existingTask.id;
      } else {
        const createdTask = await createTaskWithRetry(
          {
            workflow,
            surface,
            trigger,
            visibility,
            privacy,
            privateOwnerUserId: privacy === 'private' ? linkedUserId : null,
            state: 'active',
            ...initiatorColumns,
            ...commitAuthor,
            slackChannelId: input.channels?.slackChannelId ?? null,
            slackThreadTs: input.channels?.slackThreadTs ?? null,
            linearSessionId: input.channels?.linearSessionId ?? null,
            linearIssueId: input.channels?.linearIssueId ?? null,
            linearOrganizationId: input.channels?.linearOrganizationId ?? null,
            harness: targetHarness,
            modelProvider,
            model: effectiveTaskModel,
            title,
            ...(titleIsLocked
              ? { llmTitleCheckpoint: LLM_TITLE_LOCKED_CHECKPOINT }
              : {}),
            prompt: initialPrompt,
            requestedWorkKind: requestedWorkKindDecision.kind,
            requestedWorkKindSource: requestedWorkKindDecision.source,
            requestedWorkKindConfidence: requestedWorkKindDecision.confidence,
            repositoryName,
            repositoryUrl: repositoryName
              ? `https://github.com/${repositoryName}`
              : null,
            defaultBranch: taskWithHarnessOverrides.payload.branch ?? null,
            timestamp: nowTs,
          },
          { db: tx },
        );
        if (
          initiator.kind === 'user' &&
          linkedUserId &&
          isChatInitiationProvider(surface)
        ) {
          await recordUserChatInitiationProvider(
            linkedUserId,
            surface,
            chatInitiationOrder,
            tx,
          );
        }
        taskId = createdTask.id;
      }

      await ensureSessionForTask(tx, {
        taskId,
        fastConversationId: fastAgentSessionId,
        origin: fastAgentSessionId
          ? 'fast_delegation'
          : existingTask
            ? 'follow_up'
            : 'direct_launch',
        existingTaskReused: Boolean(existingTask),
      });

      if (input.prLinkage) {
        const prLinkage = {
          sourceControlProvider: input.prLinkage.provider,
          host: input.prLinkage.host ?? null,
          repositoryId: input.prLinkage.repositoryId ?? null,
          repository: input.prLinkage.repository,
          prNumber: input.prLinkage.prNumber,
          prUrl: input.prLinkage.prUrl,
          prTitle: input.prLinkage.prTitle ?? null,
          prSha: input.prLinkage.prSha ?? null,
          prBaseRef: input.prLinkage.prBaseRef ?? null,
          prBaseSha: input.prLinkage.prBaseSha ?? null,
        };
        const githubArtifactIds = {
          ...(input.prLinkage.githubReactionId !== undefined
            ? { githubReactionId: input.prLinkage.githubReactionId }
            : {}),
          ...(input.prLinkage.githubCheckRunId !== undefined
            ? { githubCheckRunId: input.prLinkage.githubCheckRunId }
            : {}),
          ...(input.prLinkage.githubReviewCommentId !== undefined
            ? { githubReviewCommentId: input.prLinkage.githubReviewCommentId }
            : {}),
        };

        if (existingTask) {
          const [updatedLinkage] = await tx
            .update(taskPullRequests)
            .set({ ...prLinkage, ...githubArtifactIds })
            .where(
              and(
                eq(taskPullRequests.taskId, taskId),
                eq(
                  taskPullRequests.sourceControlProvider,
                  input.prLinkage.provider,
                ),
                eq(taskPullRequests.repository, input.prLinkage.repository),
                eq(taskPullRequests.prNumber, input.prLinkage.prNumber),
              ),
            )
            .returning({ taskId: taskPullRequests.taskId });

          if (!updatedLinkage) {
            throw new Error(
              `Task ${taskId} is not linked to ${input.prLinkage.provider}:${input.prLinkage.repository}#${input.prLinkage.prNumber}.`,
            );
          }
        } else {
          await tx.insert(taskPullRequests).values({
            taskId,
            ...prLinkage,
            githubReactionId: input.prLinkage.githubReactionId ?? null,
            githubCheckRunId: input.prLinkage.githubCheckRunId ?? null,
            githubReviewCommentId:
              input.prLinkage.githubReviewCommentId ?? null,
          });
        }

        await projectPendingPrReviewEventsForAssociation(tx, {
          taskId,
          sourceControlProvider: input.prLinkage.provider,
          repository: input.prLinkage.repository,
          prNumber: input.prLinkage.prNumber,
        });
      }

      const [insertedRun] = await tx
        .insert(taskRuns)
        .values({
          taskId,
          kind: 'fresh',
          payloadKind: taskWithHarnessOverrides.type,
          actingUserId: options.skipInitialActingUser ? null : linkedUserId,
          status: options.initialStatus ?? RunStatus.Pending,
          taskPhase: options.initialTaskPhase ?? null,
          error: options.initialError ?? null,
          ...(options.initialStatus === RunStatus.Dequeued
            ? { dequeuedAt: new Date() }
            : {}),
          harness: existingTask?.harness ?? targetHarness,
          vendor: targetComputeProvider,
          port: task.payload.port,
          initialPaths,
          payload: taskWithHarnessOverrides.payload,
          keepaliveMs,
          sourceRunId: taskWithHarnessOverrides.sourceRunId ?? null,
        })
        .returning();

      if (!insertedRun) {
        throw new Error('Failed to create `task_runs` record.');
      }

      if (options.afterCreateInTransaction) {
        await options.afterCreateInTransaction(tx, insertedRun);
      }

      if (existingTask) {
        await syncTaskStateFromRuns(tx, taskId);
      }

      return {
        taskRun: insertedRun,
        createdRun: true,
        reusedTask: Boolean(existingTask),
        replayedCanceledLaunch,
      };
    });

  let persisted: Awaited<ReturnType<typeof runPersistTransaction>>;
  try {
    persisted = await runPersistTransaction();
  } catch (error) {
    if (!isPostgresDeadlockError(error)) {
      throw error;
    }
    console.warn(
      `[task-run-queue] Retrying task persistence after a deadlock: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    persisted = await runPersistTransaction();
  }
  const { taskRun, createdRun, reusedTask, replayedCanceledLaunch } = persisted;

  if (!createdRun) {
    return taskRun;
  }

  const delegated = Boolean(reusedTask || fastAgentSessionId);
  const userStartedSession =
    !delegated &&
    !replayedCanceledLaunch &&
    initiator.kind === 'user' &&
    linkedUserId !== null &&
    resolvedTaskPolicy.launchClass !== 'automation' &&
    taskRun.payloadKind !== TaskPayloadKind.SnapshotEnvironment &&
    visibility === 'visible' &&
    taskWithHarnessOverrides.sourceRunId == null;
  if (userStartedSession) {
    captureUserStartedSessionCreated({
      userId: linkedUserId,
      surface,
      trigger,
    });
  } else if (delegated) {
    void captureEvent('session_task_delegated', {
      ...(linkedUserId ? { userId: linkedUserId } : {}),
      properties: { surface, outcome: 'created' },
    });
  }

  if (shouldCaptureTaskCreatedEvent(taskRun.payloadKind)) {
    void captureEvent('task_created', {
      ...(linkedUserId ? { userId: linkedUserId } : {}),
      properties: {
        taskType: taskRun.payloadKind,
        workflow,
        surface,
        trigger,
        harness: taskRun.harness ?? null,
        model: effectiveTaskModel,
        computeProvider: taskRun.vendor ?? null,
      },
    });
  }

  if (
    shouldCaptureActivationTaskCreatedEvent({
      taskType: taskRun.payloadKind,
      workflow,
      initiator,
      sourceRunId: taskWithHarnessOverrides.sourceRunId,
      environmentDefinitionId:
        taskWithHarnessOverrides.payload.environmentDefinitionId,
      verifiesEnvironmentId:
        taskWithHarnessOverrides.payload.verifiesEnvironmentId,
    })
  ) {
    void captureActivationTaskCreated({
      workflow,
      surface,
      trigger,
      harness: taskRun.harness ?? null,
      model: effectiveTaskModel,
      computeProvider: taskRun.vendor ?? null,
    });
  }

  await pushRunOntoQueue({
    taskRun,
    scope: resolveQueueScope({
      workflow,
      payloadKind: taskRun.payloadKind,
      prLinkage: input.prLinkage,
    }),
    options,
  });

  if (
    !options.skipEarlyTitleGeneration &&
    !reusedTask &&
    !explicitTitle &&
    !hasDeterministicTaskRunTitle(task.type) &&
    initialPrompt?.trim()
  ) {
    void (async () => {
      try {
        const generatedTitle = await generateLlmTaskTitle({
          userId: linkedUserId,
          taskId: taskRun.taskId,
          messages: [{ role: 'user', text: initialPrompt }],
        });
        if (isFallbackTaskTitle(generatedTitle)) {
          return;
        }

        const hasSurfaceCallback = Boolean(options.onEarlyTitleGenerated);
        const persistedGeneratedTitle = await persistEarlyGeneratedTaskTitle({
          taskId: taskRun.taskId,
          generatedTitle,
          lockFirstMessageCheckpoint: !hasSurfaceCallback,
        });
        if (!persistedGeneratedTitle) {
          return;
        }

        if (!options.onEarlyTitleGenerated) {
          return;
        }

        try {
          await options.onEarlyTitleGenerated({
            taskRun,
            title: generatedTitle,
          });
          const lockedCheckpoint = await persistEarlyGeneratedTaskTitle({
            taskId: taskRun.taskId,
            generatedTitle,
            lockFirstMessageCheckpoint: true,
          });
          if (lockedCheckpoint) {
            return;
          }

          const [latestTask] = await db
            .select({
              title: tasks.title,
              titleEditedByUserAt: tasks.titleEditedByUserAt,
            })
            .from(tasks)
            .where(eq(tasks.id, taskRun.taskId))
            .limit(1);
          if (
            !latestTask ||
            latestTask.titleEditedByUserAt ||
            !latestTask.title ||
            latestTask.title === generatedTitle
          ) {
            return;
          }

          await options.onEarlyTitleGenerated({
            taskRun,
            title: latestTask.title,
          });
        } catch (error) {
          console.warn(
            `[enqueueTask] Early-title callback failed for task ${taskRun.taskId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      } catch (error) {
        console.warn(
          `[enqueueTask] Failed to generate early LLM title for task ${taskRun.taskId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    })();
  }

  return taskRun;
}

const RELAUNCHABLE_FAILED_START_PAYLOAD_KINDS: ReadonlySet<TaskPayloadKind> =
  new Set([
    TaskPayloadKind.StandardTask,
    TaskPayloadKind.Scan,
    TaskPayloadKind.SlackAppMention,
    TaskPayloadKind.LinearAgentSession,
    TaskPayloadKind.GithubPrReviewFollowUp,
    TaskPayloadKind.McpRecommendations,
  ]);

type FailedStartRunCandidate = Pick<
  TaskRun,
  'id' | 'status' | 'payloadKind' | 'payload'
>;

export async function getRetryableFailedStartRunIds(
  sourceRuns: FailedStartRunCandidate[],
): Promise<Set<number>> {
  const candidates = sourceRuns.filter(
    (sourceRun) =>
      sourceRun.status === RunStatus.Failed &&
      isRelaunchableFailedStartPayloadKind(sourceRun.payloadKind) &&
      Boolean(sourceRun.payload?.repo || sourceRun.payload?.environmentId),
  );
  if (candidates.length === 0) return new Set();

  const priorHarnessMessages = await db
    .selectDistinct({ runId: taskMessages.runId })
    .from(taskMessages)
    .where(
      and(
        inArray(
          taskMessages.runId,
          candidates.map((run) => run.id),
        ),
        sql`coalesce(${taskMessages.metadata}->>'source', '') <> ${TASK_KICKOFF_MESSAGE_SOURCE}`,
      ),
    );
  const runsWithHarnessMessages = new Set(
    priorHarnessMessages.map(({ runId }) => runId),
  );

  return new Set(
    candidates
      .filter((run) => !runsWithHarnessMessages.has(run.id))
      .map((run) => run.id),
  );
}

export async function canRetryFailedStart(
  sourceRun: FailedStartRunCandidate,
): Promise<boolean> {
  return (await getRetryableFailedStartRunIds([sourceRun])).has(sourceRun.id);
}

export function isRelaunchableFailedStartPayloadKind(
  payloadKind: TaskPayloadKind,
): boolean {
  return RELAUNCHABLE_FAILED_START_PAYLOAD_KINDS.has(payloadKind);
}

export const FAILED_START_AUTO_RETRY_MAX_RETRIES = 2;
export const FAILED_START_AUTO_RETRY_BASE_DELAY_MS = 1_000;

export type FailedStartRetryTrigger = 'automatic' | 'fast_parent' | 'manual';

export type FailedStartRetryResult =
  | {
      success: true;
      run: TaskRun;
      retryNumber: number;
      delayMs: number;
    }
  | {
      success: false;
      reason: 'ineligible' | 'limit_reached';
      error: string;
    };

export async function countFailedStartRetries(taskId: string): Promise<number> {
  const [{ freshRunCount = 0 } = {}] = await db
    .select({ freshRunCount: sql<number>`count(*)::int` })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskId, taskId), eq(taskRuns.kind, 'fresh')));

  return Math.max(0, freshRunCount - 1);
}

export async function retryFailedTaskStart(input: {
  sourceRun: TaskRun;
  actingUserId: string | null;
  trigger: FailedStartRetryTrigger;
}): Promise<FailedStartRetryResult> {
  if (!(await canRetryFailedStart(input.sourceRun))) {
    return {
      success: false,
      reason: 'ineligible',
      error: 'This task is not eligible for a failed-start retry.',
    };
  }

  const retries = await countFailedStartRetries(input.sourceRun.taskId);
  const isAutomatic = input.trigger !== 'manual';

  if (isAutomatic && retries >= FAILED_START_AUTO_RETRY_MAX_RETRIES) {
    return {
      success: false,
      reason: 'limit_reached',
      error: 'The failed-start retry limit has been reached.',
    };
  }

  const retryNumber = retries + 1;
  const delayMs = isAutomatic
    ? FAILED_START_AUTO_RETRY_BASE_DELAY_MS * 2 ** retries
    : 0;
  const relaunchedRun = await enqueueTaskRelaunch(
    {
      sourceRunId: input.sourceRun.id,
      actingUserId: input.actingUserId,
    },
    delayMs > 0 ? { queueAvailableAt: Date.now() + delayMs } : {},
  );

  await recordTaskRunLifecycleEvent(db, {
    runId: input.sourceRun.id,
    taskId: input.sourceRun.taskId,
    eventType: 'decision',
    message:
      input.trigger === 'manual'
        ? 'User retried sandbox startup.'
        : `Retrying sandbox startup (${retryNumber}/${FAILED_START_AUTO_RETRY_MAX_RETRIES}).`,
    details: {
      reason: 'failed_start_retry',
      trigger: input.trigger,
      retryNumber,
      maxAutomaticRetries: FAILED_START_AUTO_RETRY_MAX_RETRIES,
      delayMs,
      relaunchedRunId: relaunchedRun.id,
    },
  }).catch((error) => {
    console.warn(
      `[FailedStartRetry] Failed to record ${input.trigger} startup retry for run ${input.sourceRun.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  return { success: true, run: relaunchedRun, retryNumber, delayMs };
}

function reconstructFreshTaskFromFailedRun(sourceRun: TaskRun): FreshTask {
  const payload = {
    ...(sourceRun.payload as Record<string, unknown>),
  };

  delete payload.communicationSourceEventId;
  delete payload.launchIdempotencyKey;

  return {
    type: sourceRun.payloadKind,
    harness: sourceRun.harness ?? undefined,
    computeProvider: sourceRun.vendor ?? undefined,
    payload,
  } as FreshTask;
}

async function stampWorkspaceSourceControlProviders(
  payload: FreshTask['payload'],
  workspace: ReturnType<typeof resolveTaskWorkspace>,
): Promise<void> {
  const initialScopeWorkspace =
    workspace.type === 'no_repositories'
      ? ({ type: 'all_repositories' } as const)
      : workspace;
  const [initialRepositoryProviders, workspaceHost, repositoryProviders] =
    await Promise.all([
      resolveWorkspaceRepositoryProviders(db, initialScopeWorkspace),
      resolveWorkspaceSourceControlHost(db, initialScopeWorkspace),
      resolveWorkspaceRepositoryProviders(db, { type: 'all_repositories' }),
    ]);

  if (
    workspace.type === 'no_repositories' &&
    Object.keys(repositoryProviders).length === 0
  ) {
    payload.repositoryProviders = undefined;
    payload.sourceControlProvider = undefined;
    payload.sourceControlHost = undefined;
    return;
  }

  const isAggregateWorkspace =
    initialScopeWorkspace.type === 'repository_set' ||
    initialScopeWorkspace.type === 'all_repositories';
  const requiresCompleteCoverage =
    isAggregateWorkspace || initialScopeWorkspace.type === 'environment';
  const expectedRepositoryCount =
    initialScopeWorkspace.type === 'repository_set'
      ? new Set(initialScopeWorkspace.repositories).size
      : undefined;

  if (requiresCompleteCoverage) {
    payload.repositoryProviders = initialRepositoryProviders;
  }

  if (
    requiresCompleteCoverage &&
    (Object.keys(initialRepositoryProviders).length === 0 ||
      (expectedRepositoryCount !== undefined &&
        Object.keys(initialRepositoryProviders).length !==
          expectedRepositoryCount))
  ) {
    payload.sourceControlProvider = undefined;
    payload.sourceControlHost = undefined;
    return;
  }

  payload.repositoryProviders = repositoryProviders;

  const providers = Object.values(initialRepositoryProviders);
  const spansProviders = new Set(providers).size > 1;

  if (requiresCompleteCoverage && !spansProviders) {
    payload.sourceControlHost = workspaceHost;
  }

  if (spansProviders && !requiresCompleteCoverage) {
    payload.sourceControlHost = undefined;
  }

  const primaryProvider = providers[0];
  if (
    primaryProvider &&
    (spansProviders || payload.sourceControlProvider === undefined)
  ) {
    if (
      spansProviders ||
      (payload.sourceControlProvider !== undefined &&
        payload.sourceControlProvider !== primaryProvider)
    ) {
      payload.sourceControlHost = undefined;
    }
    payload.sourceControlProvider = primaryProvider;
  }
}

export async function enqueueTaskRelaunch(
  input: {
    sourceRunId: number;
    actingUserId: string | null;
  },
  options: EnqueueTaskOptions = {},
): Promise<TaskRun> {
  await assertDeploymentIsActive();
  await assertUserIsNotDeleted(input.actingUserId);

  const sourceRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, input.sourceRunId),
  });

  if (!sourceRun) {
    throw new Error(
      `Source run ${input.sourceRunId} was not found for task relaunch.`,
    );
  }

  if (sourceRun.status !== RunStatus.Failed) {
    throw new Error('Only failed task starts can be retried.');
  }

  if (!isRelaunchableFailedStartPayloadKind(sourceRun.payloadKind)) {
    throw new Error(
      `Task type '${sourceRun.payloadKind}' does not support start retry.`,
    );
  }

  if (!sourceRun.payload?.repo && !sourceRun.payload?.environmentId) {
    throw new Error('Failed run has no workspace information to relaunch.');
  }

  const existingTask = await db.query.tasks.findFirst({
    where: and(eq(tasks.id, sourceRun.taskId), isNull(tasks.deletedAt)),
    columns: {
      id: true,
      workflow: true,
      harness: true,
    },
  });

  if (!existingTask) {
    throw new Error(
      `Task ${sourceRun.taskId} was not found for task relaunch.`,
    );
  }

  if (!(await getRetryableFailedStartRunIds([sourceRun])).has(sourceRun.id)) {
    throw new Error(
      'Only failed environment starts can be restarted. This run already has task messages.',
    );
  }

  const task = reconstructFreshTaskFromFailedRun({
    ...sourceRun,
    harness: sourceRun.harness ?? existingTask.harness,
  });

  const workspace = resolveTaskWorkspace(task.payload);

  await stampWorkspaceSourceControlProviders(task.payload, workspace);

  const { initialPaths } = await resolveEnvironmentContext(task);
  const resolvedHarness = await resolveRequestedHarness(task);
  const targetHarness = resolvedHarness.harness;
  const { task: taskWithHarnessOverrides } = resolveEffectiveHarnessModelState({
    task,
    targetHarness,
    isSnapshotResume: false,
    sourceRunHarnessModelOverrides: undefined,
    deploymentTaskModelSettings: resolvedHarness.deploymentTaskModelSettings,
    deploymentCodeReviewModelId:
      resolvedHarness.deploymentCodeReviewModelId ?? null,
    deploymentCodeReviewReasoningEffort:
      resolvedHarness.deploymentCodeReviewReasoningEffort ?? null,
    deploymentCodingReasoningEffort:
      resolvedHarness.deploymentCodingReasoningEffort ?? null,
  });

  const resolvedTaskPolicy = resolveTaskRuntimePolicy({
    taskType: taskWithHarnessOverrides.type,
    launchClass: options.launchClass,
    appEnv: Env.APP_ENV ?? 'development',
    defaultKeepaliveMs: DEFAULT_KEEPALIVE_MS,
    delegatedKeepaliveMs: DEFAULT_DELEGATED_KEEPALIVE_MS,
    sandboxTimeoutMs: TASK_TIMEOUT_MS,
  });

  const targetComputeProvider = await resolveFreshTaskComputeProvider(
    task.computeProvider,
    resolveDefaultComputeProvider,
    task.type,
  );

  const { taskRun, created } = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM tasks WHERE id = ${existingTask.id} FOR UPDATE`,
    );

    const existingRetry = await tx.query.taskRuns.findFirst({
      where: and(
        eq(taskRuns.taskId, existingTask.id),
        eq(taskRuns.sourceRunId, sourceRun.id),
        eq(taskRuns.kind, 'fresh'),
        inArray(taskRuns.status, [...activeRunStatuses]),
      ),
    });

    if (existingRetry) {
      return { taskRun: existingRetry, created: false };
    }

    const activeRun = await tx.query.taskRuns.findFirst({
      where: and(
        eq(taskRuns.taskId, existingTask.id),
        inArray(taskRuns.status, [...activeRunStatuses]),
      ),
      columns: { id: true },
    });

    if (activeRun) {
      throw new Error('This task already has an active run.');
    }

    const stillFailed = await tx.query.taskRuns.findFirst({
      where: and(
        eq(taskRuns.id, sourceRun.id),
        eq(taskRuns.status, RunStatus.Failed),
      ),
      columns: { id: true },
    });

    if (!stillFailed) {
      throw new Error('Only failed task starts can be retried.');
    }

    const [insertedRun] = await tx
      .insert(taskRuns)
      .values({
        taskId: existingTask.id,
        kind: 'fresh',
        sourceRunId: sourceRun.id,
        payloadKind: taskWithHarnessOverrides.type,
        actingUserId: options.skipInitialActingUser ? null : input.actingUserId,
        status: options.initialStatus ?? RunStatus.Pending,
        taskPhase: options.initialTaskPhase ?? null,
        error: options.initialError ?? null,
        ...(options.initialStatus === RunStatus.Dequeued
          ? { dequeuedAt: new Date() }
          : {}),
        harness: targetHarness,
        vendor: targetComputeProvider,
        port: task.payload.port,
        initialPaths,
        payload: taskWithHarnessOverrides.payload,
        keepaliveMs: resolvedTaskPolicy.keepaliveMs,
      })
      .returning();

    if (!insertedRun) {
      throw new Error('Failed to create `task_runs` record.');
    }

    if (options.afterCreateInTransaction) {
      await options.afterCreateInTransaction(tx, insertedRun);
    }

    await syncTaskStateFromRuns(tx, existingTask.id);

    return { taskRun: insertedRun, created: true };
  });

  if (!created) {
    return taskRun;
  }

  void captureEvent('task_created', {
    ...(input.actingUserId ? { userId: input.actingUserId } : {}),
    properties: {
      taskType: taskRun.payloadKind,
      workflow: existingTask.workflow,
      harness: taskRun.harness ?? null,
      computeProvider: taskRun.vendor ?? null,
      relaunch: true,
      sourceRunId: sourceRun.id,
    },
  });

  await pushRunOntoQueue({
    taskRun,
    scope: resolveQueueScope({
      workflow: existingTask.workflow as TaskWorkflow,
      payloadKind: taskRun.payloadKind,
    }),
    options,
  });

  return taskRun;
}

function inheritSnapshotResumeSourceControlStamps(
  payload: SnapshotResumeTask['payload'],
  sourcePayload: unknown,
): void {
  const source = (sourcePayload ?? {}) as {
    repositoryProviders?: unknown;
    sourceControlProvider?: unknown;
    sourceControlHost?: unknown;
  };

  const inheritsProvider = payload.sourceControlProvider === undefined;
  const provider = sourceControlProviderSchema.safeParse(
    source.sourceControlProvider,
  );

  if (inheritsProvider) {
    if (provider.success) {
      payload.sourceControlProvider = provider.data;
    }
  }

  const usesSourceProvider =
    provider.success && payload.sourceControlProvider === provider.data;

  if (usesSourceProvider && payload.repositoryProviders === undefined) {
    const repositoryProviders = z
      .record(z.string(), sourceControlProviderSchema)
      .safeParse(source.repositoryProviders);

    if (repositoryProviders.success) {
      payload.repositoryProviders = repositoryProviders.data;
    }
  }

  if (
    inheritsProvider &&
    provider.success &&
    payload.sourceControlHost === undefined
  ) {
    const host =
      typeof source.sourceControlHost === 'string'
        ? source.sourceControlHost.trim()
        : '';

    if (host) {
      payload.sourceControlHost = host;
    }
  }
}

function inheritSnapshotResumeFastAgentParent(
  payload: SnapshotResumeTask['payload'],
  sourcePayload: unknown,
): void {
  const parent = getFastAgentParentFromPayload(sourcePayload);
  if (parent && !payload.fastAgentParent) {
    payload.fastAgentParent = parent;
  }
  if (
    parent &&
    getTaskReportConsumerFromPayload(sourcePayload) === 'orchestrator' &&
    !payload.reportConsumer
  ) {
    payload.reportConsumer = 'orchestrator';
  }
}

function inheritSnapshotResumeFastAgentSession(
  payload: SnapshotResumeTask['payload'],
  sourcePayload: unknown,
): void {
  const fastAgentSessionId = z
    .string()
    .check(z.guid())
    .safeParse(
      sourcePayload && typeof sourcePayload === 'object'
        ? (sourcePayload as Record<string, unknown>).fastAgentSessionId
        : undefined,
    );
  if (fastAgentSessionId.success && !payload.fastAgentSessionId) {
    payload.fastAgentSessionId = fastAgentSessionId.data;
  }
}

function inheritSnapshotResumeCommunicationContext(
  payload: SnapshotResumeTask['payload'],
  sourcePayload: unknown,
): void {
  if (
    sourcePayload &&
    typeof sourcePayload === 'object' &&
    !Array.isArray(sourcePayload) &&
    (sourcePayload as Record<string, unknown>).communicationContextInherited ===
      true
  ) {
    payload.communicationContextInherited = true;
  }

  if (
    sourcePayload &&
    typeof sourcePayload === 'object' &&
    !Array.isArray(sourcePayload) &&
    (sourcePayload as Record<string, unknown>).liveTaskStream === true
  ) {
    payload.liveTaskStream = true;
  }
}

async function enqueueSnapshotResume(
  input: ResumeTaskLaunch,
  options: EnqueueTaskOptions,
): Promise<TaskRun> {
  const { task } = input;
  const actingUserId = options.skipInitialActingUser
    ? null
    : (input.actingUserId ?? null);

  const sourceRunId = task.sourceRunId ?? task.payload.sourceRunId;
  const sourceSnapshotId =
    task.sourceSnapshotId ?? task.payload.sourceSnapshotId;

  if (!sourceRunId) {
    throw new Error('A snapshot resume requires a source run id.');
  }

  await assertUserIsNotDeleted(actingUserId);

  const sourceRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, sourceRunId),
    columns: {
      id: true,
      taskId: true,
      harness: true,
      vendor: true,
      payloadKind: true,
      sourceRunId: true,
      payload: true,
    },
  });

  if (!sourceRun) {
    throw new Error(
      `Source run ${sourceRunId} was not found for snapshot resume.`,
    );
  }

  inheritSnapshotResumeSourceControlStamps(task.payload, sourceRun.payload);
  inheritSnapshotResumeFastAgentParent(task.payload, sourceRun.payload);
  inheritSnapshotResumeFastAgentSession(task.payload, sourceRun.payload);
  inheritSnapshotResumeCommunicationContext(task.payload, sourceRun.payload);

  await recordSnapshotResumeRequestEvent({
    runId: sourceRun.id,
    taskId: sourceRun.taskId,
    eventType: 'decision',
    message: 'Snapshot resume requested.',
    details: {
      stage: 'request',
      sourceRunId: sourceRun.id,
      sourceSnapshotId: sourceSnapshotId ?? null,
      actingUserId,
    },
  });

  const { initialPaths } = await resolveEnvironmentContext(task);

  const sourceJobHarness = sourceRun.harness;
  const sourceJobVendor = resolveComputeProviderTarget(sourceRun.vendor);
  const sourceRunPayloadModelState = sourceRun.payload as {
    harnessModelOverrides?: import('@roomote/types').HarnessModelOverrides;
    modelRoleOverrides?: import('@roomote/types').TaskModelRoleOverrides;
    reasoningEffort?: unknown;
  } | null;
  const sourceRunHarnessModelOverrides =
    sourceRunPayloadModelState?.harnessModelOverrides;

  if (
    !task.payload.modelRoleOverrides &&
    sourceRunPayloadModelState?.modelRoleOverrides
  ) {
    task.payload.modelRoleOverrides =
      sourceRunPayloadModelState.modelRoleOverrides;
  }

  if (
    !task.payload.reasoningEffort &&
    isReasoningEffort(sourceRunPayloadModelState?.reasoningEffort)
  ) {
    task.payload.reasoningEffort = sourceRunPayloadModelState.reasoningEffort;
  }

  let sourceTaskType = sourceRun.payloadKind;
  let parentRunId = sourceRun.sourceRunId;

  while (
    sourceTaskType === TaskPayloadKind.SnapshotResume &&
    parentRunId !== null
  ) {
    const parentRun = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, parentRunId),
      columns: { payloadKind: true, sourceRunId: true, payload: true },
    });

    if (!parentRun) {
      break;
    }

    inheritSnapshotResumeSourceControlStamps(task.payload, parentRun.payload);

    sourceTaskType = parentRun.payloadKind;
    parentRunId = parentRun.sourceRunId;
  }

  if (task.harness && sourceJobHarness !== task.harness) {
    console.warn(
      `[enqueueTask] SnapshotResume harness override: requested=${task.harness}, source=${sourceJobHarness}`,
    );
  }

  if (
    sourceJobVendor &&
    task.computeProvider &&
    sourceJobVendor !== task.computeProvider
  ) {
    console.warn(
      `[enqueueTask] SnapshotResume computeProvider override: requested=${task.computeProvider}, source=${sourceJobVendor}`,
    );
  }

  const resolvedHarness = await resolveRequestedHarness(task);
  const targetHarness = sourceJobHarness ?? resolvedHarness.harness;
  const { task: taskWithHarnessOverrides } = resolveEffectiveHarnessModelState({
    task,
    targetHarness,
    isSnapshotResume: true,
    sourceRunHarnessModelOverrides,
    sourceTaskType,
    deploymentTaskModelSettings: resolvedHarness.deploymentTaskModelSettings,
    deploymentCodeReviewModelId:
      resolvedHarness.deploymentCodeReviewModelId ?? null,
    deploymentCodeReviewReasoningEffort:
      resolvedHarness.deploymentCodeReviewReasoningEffort ?? null,
    deploymentCodingReasoningEffort:
      resolvedHarness.deploymentCodingReasoningEffort ?? null,
  });

  const targetComputeProvider =
    sourceJobVendor ??
    (await resolveComputeProviderTarget(
      task.computeProvider,
      resolveDefaultComputeProvider,
    ));

  const resolvedTaskPolicy = resolveTaskRuntimePolicy({
    taskType: TaskPayloadKind.SnapshotResume,
    launchClass: options.launchClass,
    appEnv: Env.APP_ENV ?? 'development',
    defaultKeepaliveMs: DEFAULT_KEEPALIVE_MS,
    delegatedKeepaliveMs: DEFAULT_DELEGATED_KEEPALIVE_MS,
    sandboxTimeoutMs: TASK_TIMEOUT_MS,
  });

  let taskRun: TaskRun;

  try {
    taskRun = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${SNAPSHOT_RESUME_ADVISORY_LOCK_NAMESPACE}, ${sourceRun.id})`,
      );

      const existingResume = await tx.query.taskRuns.findFirst({
        where: and(
          eq(taskRuns.sourceRunId, sourceRun.id),
          eq(taskRuns.kind, 'resume'),
          isNull(taskRuns.canceledAt),
        ),
        columns: { id: true },
      });
      if (existingResume) {
        throw new SnapshotResumeAlreadyExistsError(existingResume.id);
      }

      const [insertedRun] = await tx
        .insert(taskRuns)
        .values({
          taskId: sourceRun.taskId,
          kind: 'resume',
          sourceRunId: sourceRun.id,
          payloadKind: TaskPayloadKind.SnapshotResume,
          actingUserId,
          status: options.initialStatus ?? RunStatus.Pending,
          taskPhase: options.initialTaskPhase ?? null,
          error: options.initialError ?? null,
          ...(options.initialStatus === RunStatus.Dequeued
            ? { dequeuedAt: new Date() }
            : {}),
          harness: targetHarness,
          vendor: targetComputeProvider,
          port: task.payload.port,
          initialPaths,
          payload: taskWithHarnessOverrides.payload,
          sourceSnapshotId: sourceSnapshotId ?? null,
          keepaliveMs: resolvedTaskPolicy.keepaliveMs,
        })
        .returning();

      if (!insertedRun) {
        throw new Error('Failed to create `task_runs` record.');
      }

      if (options.afterCreateInTransaction) {
        await options.afterCreateInTransaction(tx, insertedRun);
      }

      await releaseAgentSafetyStopForResume(tx, sourceRun.taskId);

      await syncTaskStateFromRuns(tx, sourceRun.taskId);

      return insertedRun;
    });
  } catch (error) {
    await recordSnapshotResumeRequestEvent({
      runId: sourceRun.id,
      taskId: sourceRun.taskId,
      eventType: 'failed',
      message: 'Snapshot resume request failed before a child run was created.',
      details: {
        stage: 'request',
        sourceRunId: sourceRun.id,
        sourceSnapshotId: sourceSnapshotId ?? null,
        actingUserId,
        error: error instanceof Error ? error.message : String(error),
      },
    });

    throw error;
  }

  void captureEvent('task_created', {
    ...(actingUserId ? { userId: actingUserId } : {}),
    properties: {
      taskType: taskRun.payloadKind,
      harness: taskRun.harness ?? null,
      computeProvider: taskRun.vendor ?? null,
    },
  });

  await recordSnapshotResumeRequestEvent({
    runId: sourceRun.id,
    taskId: sourceRun.taskId,
    eventType: 'enqueued',
    message: `Created SnapshotResume run #${taskRun.id}.`,
    details: {
      stage: 'request',
      sourceRunId: sourceRun.id,
      sourceSnapshotId: sourceSnapshotId ?? null,
      resumeRunId: taskRun.id,
      resumeTaskId: taskRun.taskId,
      actingUserId,
    },
  });

  await pushRunOntoQueue({
    taskRun,
    scope: randomUUID(),
    options,
  });

  return taskRun;
}

async function recordSnapshotResumeRequestEvent(input: {
  runId: number;
  taskId?: string;
  eventType: 'decision' | 'enqueued' | 'failed';
  message: string;
  details: Record<string, unknown>;
}): Promise<void> {
  try {
    await recordSnapshotResumeEvent(db, {
      runId: input.runId,
      taskId: input.taskId,
      eventType: input.eventType,
      message: input.message,
      details: input.details,
    });
  } catch (error) {
    console.warn(
      `[enqueueTask] Failed to persist snapshot resume event for source run #${input.runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function dequeueTaskRun(): Promise<number | null> {
  const entry = await TaskRunQueue.getInstance().dequeue();
  return entry ? entry.id : null;
}

export function removeTaskRunQueueEntry(taskRun: TaskRun): Promise<boolean> {
  return TaskRunQueue.getInstance().removeEntry(taskRun.id);
}

export function releaseTaskRun(taskRun: TaskRun): Promise<boolean> {
  const scope = getRunLockScope(taskRun);

  return scope
    ? TaskRunQueue.getInstance().releaseLock(scope, taskRun.id)
    : Promise.resolve(false);
}

export async function isTaskRunLocked(taskRun: TaskRun): Promise<boolean> {
  const scope = getRunLockScope(taskRun);
  return scope ? TaskRunQueue.getInstance().isLocked(scope) : false;
}

export async function getTaskRunLockTTL(taskRun: TaskRun): Promise<number> {
  const scope = getRunLockScope(taskRun);
  return scope ? TaskRunQueue.getInstance().getLockTTL(scope) : -2;
}
