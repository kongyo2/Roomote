import { distillTaskRunTurnMemory } from '@roomote/cloud-agents/server';
import { redactBrainText } from '@roomote/communication/redact-brain-text';
import {
  db,
  backfillBrainMemoryEvents,
  claimPendingBrainMemoryEvents,
  claimPendingFastAgentMemoryEvents,
  getBrainSyncState,
  upsertBrainSyncState,
  environments,
  fastAgentConversations,
  markBrainMemoryEvent,
  markFastAgentMemoryEvent,
  settleBrainMemoryEvent,
  releaseBrainMemoryEvents,
  releaseFastAgentMemoryEvents,
  deleteBrainSyncStateFamily,
  settleFastAgentMemoryEvent,
  pullRequestFacts,
  taskPullRequests,
  taskRuns,
  users,
  and,
  eq,
  gt,
  gte,
  or,
  renameBrainSyncStateFamilyPrefix,
  type BrainMemoryEventRow,
  type FastAgentMemoryEventRow,
  type BrainPageRetirementRow,
  claimPendingBrainPageRetirements,
  markBrainPageRetirement,
  rearmBrainPageRetirement,
  releaseBrainPageRetirements,
  settleBrainPageRetirement,
} from '@roomote/db/server';
import {
  parseBrainToolPayloads,
  postBrainToolCall,
  isBrainEmbeddingAvailable,
  requestHomeComposerRecommendationPrecomputeForRun,
  resolveBrainConnection,
} from '@roomote/sdk/server';
import {
  BRAIN_COLLECTOR_IDS,
  BRAIN_PAGE_TYPES,
  type PullRequestStatus,
  RunStatus,
  TaskPayloadKind,
  type TaskWorkflow,
  ACP_ENVELOPE_EVENT_TYPES,
  isSystemInjectedAcpPromptText,
  normalizeTranscriptUserText,
  brainNamespacePrefix,
  fastConversationMemorySlug,
  taskMemorySlug,
  getLinkedEnvironmentIdFromPayload,
  renderBrainFrontmatter,
} from '@roomote/types';

import { runBrainCollectors } from './brain-collectors';
import {
  brainSafeIdentityValue,
  personIdentitySlug,
} from './brain-collectors/identity';
import { drainMemoryOutboxBatch } from './memory-outbox-drain';
import {
  runSlackDayPageCensus,
  runSlackDayPageInventoryMaintenance,
} from './brain-collectors/slack-day-page-inventory';
import { slackPublicChannelsCollector } from './brain-collectors/slack-public-channels';

const LOG_PREFIX = '[brainOutboxDrain]';
const TASK_MEMORY_COLLECTOR_ID = BRAIN_COLLECTOR_IDS.taskMemories;
const SUPERSEDED_TASK_MEMORY_COLLECTOR_IDS = ['task-memory:effective-date-v2'];
const LINKABLE_REPLAY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const TASK_REQUEST_CHAR_CAP = 1_500;
const CLAIM_BATCH_SIZE = 10;
const MAX_BATCHES_PER_TICK = 20;
const MAX_ATTEMPTS = 5;
const PR_FACTS_COLLECTOR_ID = BRAIN_COLLECTOR_IDS.pullRequestFacts;
const PR_FACTS_OVERLAP_MS = 24 * 60 * 60 * 1000;
const BACKFILL_CONTINUATION_DELAY_MS = 1_000;

const BACKFILL_RUN_BUDGET_MS = 10 * 60 * 1000;

export { redactBrainText };

type IngestPage = {
  slug: string;
  title: string;
  content: string;
};

export class BrainRateLimitedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrainRateLimitedError';
  }
}

class BrainNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrainNotReadyError';
  }
}

export function isBrainRateLimited(error: unknown): boolean {
  return error instanceof BrainRateLimitedError;
}

export function isBrainNotReady(error: unknown): boolean {
  return error instanceof BrainNotReadyError;
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

export function isBrainUnreachable(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; current && depth < 5; depth++) {
    if (current instanceof Error) {
      const code = (current as NodeJS.ErrnoException).code;
      if (code && NETWORK_ERROR_CODES.has(code)) {
        return true;
      }
      if (
        current.message === 'fetch failed' ||
        /socket hang up|other side closed|terminated|premature close/i.test(
          current.message,
        )
      ) {
        return true;
      }
      current = current.cause;
    } else {
      break;
    }
  }

  return false;
}

export async function callBrainWriteTool(
  connection: { baseUrl: string; token: string },
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  let response: Awaited<ReturnType<typeof postBrainToolCall>>;

  try {
    response = await postBrainToolCall(connection, name, args);
  } catch (error) {
    if (isBrainUnreachable(error)) {
      throw new BrainNotReadyError(
        `gbrain ${name} unreachable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    throw error;
  }

  const { status, ok, body } = response;

  if (status === 429) {
    throw new BrainRateLimitedError(
      `gbrain ${name} rate limited: ${body.slice(0, 300)}`,
    );
  }

  let toolError: string | null = null;

  try {
    parseBrainToolPayloads(body, name);
  } catch (error) {
    toolError = error instanceof Error ? error.message : String(error);
  }

  const failed = !ok || toolError !== null;
  const failureText = `${toolError ?? ''} ${body.slice(0, 300)}`;

  if (failed && /embed\(|embedding/i.test(failureText)) {
    throw new BrainNotReadyError(
      `gbrain ${name} could not embed: ${failureText.slice(0, 300)}`,
    );
  }

  if (failed) {
    throw new Error(`gbrain ${name} failed: ${failureText.slice(0, 300)}`);
  }

  return body;
}

export async function postToBrain(
  page: IngestPage,
  connection: { baseUrl: string; token: string },
): Promise<void> {
  await callBrainWriteTool(connection, 'put_page', {
    slug: page.slug,
    content: page.content,
  });
}

export async function retireBrainPage(
  slug: string,
  connection: { baseUrl: string; token: string },
): Promise<void> {
  try {
    await callBrainWriteTool(connection, 'delete_page', { slug });
  } catch (error) {
    if (isBrainRateLimited(error) || isBrainNotReady(error)) throw error;

    const message = error instanceof Error ? error.message : String(error);
    if (/page_not_found|not[ _]found/i.test(message)) return;
    throw error;
  }
}

type TaskPullRequestOutcome = 'merged' | 'closed' | 'open';

export function summarizePullRequestOutcome(
  pullRequests: Array<{ status?: PullRequestStatus | null }>,
): TaskPullRequestOutcome | null {
  if (pullRequests.length === 0) {
    return null;
  }

  if (pullRequests.some((pr) => pr.status === 'merged')) {
    return 'merged';
  }

  if (pullRequests.some((pr) => pr.status == null)) {
    return null;
  }

  if (pullRequests.every((pr) => pr.status === 'closed')) {
    return 'closed';
  }

  return 'open';
}

function describePullRequestStatus(
  status: PullRequestStatus | null | undefined,
): string {
  switch (status) {
    case 'merged':
      return 'merged';
    case 'closed':
      return 'closed without merging';
    case 'draft':
      return 'still open as a draft';
    case 'open':
      return 'still open';
    default:
      return 'status unknown';
  }
}

function describePullRequestOutcome(
  outcome: TaskPullRequestOutcome,
  count: number,
): string {
  const noun = count === 1 ? 'the pull request' : 'the pull requests';

  switch (outcome) {
    case 'merged':
      return count === 1
        ? 'Outcome: the pull request was merged, so this work shipped.'
        : 'Outcome: at least one pull request was merged, so this work shipped.';
    case 'closed':
      return `Outcome: ${noun} closed without merging, so this work did not ship as written. Treat the approach with that in mind.`;
    case 'open':
      return `Outcome: ${noun} ${count === 1 ? 'was' : 'were'} still open when this memory was last refreshed.`;
  }
}

export function resolveTaskMemoryRequest(
  payload: Record<string, unknown>,
  workflow: TaskWorkflow,
): string | null {
  if (workflow !== 'standard') {
    return null;
  }

  if (payload.visibleInTranscript === false) {
    return null;
  }

  const raw =
    [
      payload.description,
      payload.text,
      payload.commentBody,
      payload.issueDescription,
      payload.issueTitle,
    ].find(
      (value): value is string =>
        typeof value === 'string' && value.trim() !== '',
    ) ?? null;

  if (!raw || isSystemInjectedAcpPromptText(raw)) {
    return null;
  }

  const text = normalizeTranscriptUserText(
    raw,
    ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
  )?.trim();

  if (!text) {
    return null;
  }

  return text.length > TASK_REQUEST_CHAR_CAP
    ? `${text.slice(0, TASK_REQUEST_CHAR_CAP)}\n\n_Request truncated; open the task for the rest._`
    : text;
}

type TaskMemoryInitiator =
  | {
      kind: 'user';
      userId: string | null;
      name: string | null;
    }
  | { kind: 'automation'; automation: string };

function describeInitiator(
  initiator: TaskMemoryInitiator,
  workflow: TaskWorkflow,
): {
  fields: string[];
  line: string | null;
} {
  if (initiator.kind === 'automation') {
    return {
      fields: [`initiated_by_automation: ${initiator.automation}`],
      line: `Initiated by the ${initiator.automation} automation.`,
    };
  }

  if (workflow !== 'standard') {
    return { fields: [], line: null };
  }

  const name = initiator.name ? brainSafeIdentityValue(initiator.name) : '';

  if (initiator.userId) {
    const slug = personIdentitySlug(initiator.userId);
    const title = name || 'Roomote member';

    return {
      fields: [
        `initiated_by: ${JSON.stringify(title)}`,
        `roomote_user_id: ${initiator.userId}`,
        `initiated_by_person: ${JSON.stringify(slug)}`,
      ],
      line: `Initiated by [${title}](${slug}).`,
    };
  }

  if (name) {
    return {
      fields: [`initiated_by: ${JSON.stringify(name)}`],
      line: `Initiated by ${name}.`,
    };
  }

  return { fields: [], line: null };
}

export function buildMemoryPage(input: {
  runId: number;
  taskId: string;
  taskTitle: string;
  completedAt: Date | null;
  environmentName: string | null;
  agentSummary: string | null;
  initiator: TaskMemoryInitiator;
  workflow: TaskWorkflow;
  request: string | null;
  pullRequests: Array<{
    repository: string | null;
    prNumber: number | null;
    prTitle: string | null;
    prUrl: string;
    status?: PullRequestStatus | null;
  }>;
}): IngestPage {
  const completedAtIso = input.completedAt?.toISOString();
  const completed = completedAtIso ?? 'unknown';
  const completedDate = completedAtIso?.slice(0, 10);
  const outcome = summarizePullRequestOutcome(input.pullRequests);
  const initiator = describeInitiator(input.initiator, input.workflow);
  const prLines = input.pullRequests.map((pr) => {
    const label =
      pr.repository && pr.prNumber
        ? `${pr.repository}#${pr.prNumber}`
        : pr.prUrl;

    return `- ${label}${pr.prTitle ? `: ${pr.prTitle}` : ''} (${pr.prUrl}): ${describePullRequestStatus(pr.status)}`;
  });

  const content = [
    ...renderBrainFrontmatter({
      type: BRAIN_PAGE_TYPES.taskMemory,
      title: input.taskTitle,
      created: completedAtIso ?? null,
      fields: [
        `roomote_task_id: ${input.taskId}`,
        `roomote_run_id: ${input.runId}`,
        ...initiator.fields,
        completedDate && `date: ${completedDate}`,
        `completed_at: ${completed}`,
        input.environmentName && `environment: ${input.environmentName}`,
        outcome && `pr_outcome: ${outcome}`,
        'provenance: roomote-task-memory',
      ],
    }),
    '',
    `# ${input.taskTitle}`,
    '',
    ...(initiator.line ? [initiator.line, ''] : []),
    ...(input.request ? ['## Request', '', input.request, ''] : []),
    ...(input.agentSummary
      ? [input.agentSummary, '']
      : ['## Outcome', '', `Task completed at ${completed}.`, '']),
    ...(prLines.length > 0
      ? [
          '## Pull requests',
          '',
          ...prLines,
          '',
          ...(outcome
            ? [
                describePullRequestOutcome(outcome, input.pullRequests.length),
                '',
              ]
            : []),
        ]
      : []),
  ].join('\n');

  return {
    slug: taskMemorySlug(input.taskId, input.runId),
    title: input.taskTitle,
    content: redactBrainText(content),
  };
}

export async function brainOutboxDrainJob(): Promise<void> {
  const connection = await resolveReadyBrain();

  if (!connection) {
    return;
  }

  await backfillTaskHistoryOnce();

  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
    const drained = await drainOneBatch(connection);

    if (!drained) {
      break;
    }
  }

  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
    const drained = await drainOneFastMemoryBatch(connection);

    if (!drained) {
      break;
    }
  }

  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch++) {
    const drained = await drainOneBrainRetirementBatch(connection);

    if (!drained) break;
  }
}

async function resolveReadyBrain(): Promise<{
  baseUrl: string;
  token: string;
} | null> {
  if (!(await isBrainEmbeddingAvailable())) {
    return null;
  }

  return resolveBrainConnection('ingest');
}

async function backfillTaskHistoryOnce(): Promise<void> {
  for (const collectorId of SUPERSEDED_TASK_MEMORY_COLLECTOR_IDS) {
    await deleteBrainSyncStateFamily(db, collectorId);
  }

  const state = await getBrainSyncState(db, TASK_MEMORY_COLLECTOR_ID);

  if (state?.backfillCompletedAt) {
    return;
  }

  const enqueued = await backfillBrainMemoryEvents(db, {
    requeueLinkable: {
      completedAfter: new Date(Date.now() - LINKABLE_REPLAY_WINDOW_MS),
    },
  });

  await upsertBrainSyncState(db, TASK_MEMORY_COLLECTOR_ID, {
    backfillCompletedAt: new Date(),
  });

  console.log(
    `${LOG_PREFIX} enqueued ${enqueued} completed runs from task history`,
  );
}

let brainCollectorsInFlight = false;

let resumePullRequestFactsExactly = false;

export async function brainCollectorsJob(): Promise<void> {
  if (brainCollectorsInFlight) {
    console.log(`${LOG_PREFIX} collectors already running; skipping this tick`);
    return;
  }

  brainCollectorsInFlight = true;

  try {
    await runBrainCollectorsJob();
  } finally {
    brainCollectorsInFlight = false;
  }
}

async function runBrainCollectorsJob(): Promise<void> {
  const connection = await resolveReadyBrain();

  if (!connection) {
    return;
  }

  try {
    await runSlackDayPageInventoryMaintenance(slackPublicChannelsCollector.id);
    await runSlackDayPageCensus();
  } catch (error) {
    console.warn(
      `${LOG_PREFIX} slack day-page census failed; slack collection stays held: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  try {
    await renameBrainSyncStateFamilyPrefix(
      db,
      'github-issues:occurrence-date-v2',
      BRAIN_COLLECTOR_IDS.githubIssues,
    );
  } catch (error) {
    console.warn(
      `${LOG_PREFIX} github stream-row migration failed; retrying next tick: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  let includeIncremental = true;
  let continueCollectorIds: string[] = [];
  let restartPullRequestFactsFromOverlap = !resumePullRequestFactsExactly;

  const outcome = await drainBrainHistoricalIngestion({
    async runPass() {
      const pullRequestFactsResult = await syncPullRequestFacts(connection, {
        restartFromOverlap: restartPullRequestFactsFromOverlap,
      });
      restartPullRequestFactsFromOverlap = false;

      if (pullRequestFactsResult.interrupted) {
        return { progressed: false, interrupted: true };
      }

      const collectorResult = await runBrainCollectors(connection, {
        includeIncremental,
        continueCollectorIds,
      });
      includeIncremental = false;
      continueCollectorIds =
        collectorResult.historicalPendingCollectorIds ?? [];

      return {
        progressed:
          pullRequestFactsResult.progressed ||
          collectorResult.backfillProgressed ||
          continueCollectorIds.length > 0,
        interrupted: collectorResult.interrupted,
      };
    },
  });
  resumePullRequestFactsExactly = outcome === 'budget';
}

export async function drainBrainHistoricalIngestion(input: {
  runPass: () => Promise<{ progressed: boolean; interrupted: boolean }>;
  wait?: () => Promise<void>;
  budgetMs?: number;
  now?: () => number;
}): Promise<'settled' | 'interrupted' | 'budget'> {
  const now = input.now ?? Date.now;
  const budgetMs = input.budgetMs ?? BACKFILL_RUN_BUDGET_MS;
  const startedAt = now();
  const wait =
    input.wait ??
    (() =>
      new Promise((resolve) =>
        setTimeout(resolve, BACKFILL_CONTINUATION_DELAY_MS),
      ));

  for (;;) {
    const result = await input.runPass();

    if (result.interrupted) {
      return 'interrupted';
    }

    if (!result.progressed) {
      return 'settled';
    }

    if (now() - startedAt >= budgetMs) {
      console.log(
        `${LOG_PREFIX} historical ingestion advanced; resuming on the next scheduled tick`,
      );
      return 'budget';
    }

    console.log(
      `${LOG_PREFIX} historical ingestion advanced; continuing without waiting for the next scheduled tick`,
    );
    await wait();
  }
}

export function requestHomeComposerPrecomputeAfterMemorySettlement(
  runId: number,
  result: 'settled' | 'superseded',
): void {
  if (result === 'settled') {
    void requestHomeComposerRecommendationPrecomputeForRun(runId).catch(() =>
      console.warn(
        `${LOG_PREFIX} failed to request Home recommendation precompute`,
      ),
    );
  }
}

const DISTILLATION_MAX_RUN_AGE_MS = 24 * 60 * 60 * 1_000;

async function distillUnrecordedTaskMemory(input: {
  runId: number;
  taskId: string;
  userId: string | null;
  workflow: TaskWorkflow;
  completedAt: Date | null;
  agentSummary: string | null;
}): Promise<string | null> {
  if (
    !input.completedAt ||
    Date.now() - input.completedAt.getTime() > DISTILLATION_MAX_RUN_AGE_MS
  ) {
    return input.agentSummary;
  }

  return (
    (await distillTaskRunTurnMemory({
      runId: input.runId,
      taskId: input.taskId,
      userId: input.userId,
      workflow: input.workflow,
      requeue: false,
    })) ?? input.agentSummary
  );
}

export async function drainOneBatch(connection: {
  baseUrl: string;
  token: string;
}): Promise<boolean> {
  return drainMemoryOutboxBatch<BrainMemoryEventRow, IngestPage>(
    {
      claim: () => claimPendingBrainMemoryEvents(db, CLAIM_BATCH_SIZE),
      async prepare(event) {
        const run = await db.query.taskRuns.findFirst({
          where: eq(taskRuns.id, event.runId),
          with: { task: { with: { initiatorUser: true } } },
        });

        if (!run) {
          await markBrainMemoryEvent(
            db,
            event.id,
            'skipped',
            'run no longer exists',
          );
          return null;
        }

        if (run.task.privacy === 'private') {
          await markBrainMemoryEvent(db, event.id, 'skipped', 'private task');
          return null;
        }

        if (run.task.deletedAt) {
          await markBrainMemoryEvent(db, event.id, 'skipped', 'task deleted');
          await rearmBrainPageRetirement(
            db,
            taskMemorySlug(run.taskId, run.id),
          );
          return null;
        }

        if (run.status !== RunStatus.Completed) {
          const settled =
            run.status === RunStatus.Failed ||
            run.status === RunStatus.Canceled;

          await markBrainMemoryEvent(
            db,
            event.id,
            settled ? 'skipped' : 'pending',
            `run status is ${run.status}`,
          );

          if (!settled) {
            await releaseBrainMemoryEvents(db, [event.id]);
          }

          return null;
        }

        if (run.payloadKind === TaskPayloadKind.SnapshotEnvironment) {
          await markBrainMemoryEvent(
            db,
            event.id,
            'skipped',
            'snapshot environment maintenance task',
          );
          return null;
        }

        const prRows = await db
          .select()
          .from(taskPullRequests)
          .where(eq(taskPullRequests.taskId, run.taskId));

        const environmentId = getLinkedEnvironmentIdFromPayload(run.payload);
        let environmentName: string | null = null;

        if (environmentId) {
          const [environment] = await db
            .select({ name: environments.name })
            .from(environments)
            .where(eq(environments.id, environmentId))
            .limit(1);
          environmentName = environment?.name ?? null;
        }

        const task = run.task;
        const initiator: TaskMemoryInitiator =
          task.initiatorKind === 'automation' && task.initiatorAutomation
            ? { kind: 'automation', automation: task.initiatorAutomation }
            : {
                kind: 'user',
                userId: task.initiatorUser?.id ?? null,
                name: task.initiatorUser?.name ?? task.actorDisplayName,
              };

        const request = resolveTaskMemoryRequest(
          run.payload as Record<string, unknown>,
          task.workflow,
        );
        const agentSummary = await distillUnrecordedTaskMemory({
          runId: run.id,
          taskId: run.taskId,
          userId: task.initiatorUser?.id ?? null,
          workflow: task.workflow,
          completedAt: run.completedAt,
          agentSummary: event.agentSummary,
        });

        const page = buildMemoryPage({
          environmentName,
          agentSummary,
          runId: run.id,
          taskId: run.taskId,
          taskTitle: task.title,
          completedAt: run.completedAt,
          initiator,
          workflow: task.workflow,
          request,
          pullRequests: prRows.map((pr) => ({
            repository: pr.repository,
            prNumber: pr.prNumber,
            prTitle: pr.prTitle,
            prUrl: pr.prUrl,
            status: pr.status,
          })),
        });

        return {
          page,
          settledMessage: `ingested memory for run ${event.runId}`,
          supersededMessage: `run ${event.runId} gained a newer summary mid-write; re-ingesting next tick`,
        };
      },
      write: (page) => postToBrain(page, connection),
      afterWrite: (_event, page) => rearmBrainPageRetirement(db, page.slug),
      mark: (id, status, lastError) =>
        markBrainMemoryEvent(db, id, status, lastError),
      release: (ids) => releaseBrainMemoryEvents(db, ids),
      settle: (id, revision, outcome, lastError) =>
        lastError === undefined
          ? settleBrainMemoryEvent(db, id, revision, outcome)
          : settleBrainMemoryEvent(db, id, revision, outcome, lastError),
      classifyBackpressure: (error) =>
        isBrainRateLimited(error)
          ? 'rate-limited'
          : isBrainNotReady(error)
            ? 'not-ready'
            : null,
      onSettled: (event, prepared, result) => {
        console.log(
          `${LOG_PREFIX} ${result === 'settled' ? prepared.settledMessage : prepared.supersededMessage} (${prepared.page.slug})`,
        );
        requestHomeComposerPrecomputeAfterMemorySettlement(event.runId, result);
      },
      onBackpressure: (kind) =>
        console.log(
          `${LOG_PREFIX} ${kind === 'rate-limited' ? 'rate limited by' : 'cannot reach or embed into'} the brain; pausing until next tick`,
        ),
      onFailure: (event, terminal, message) =>
        console.warn(
          `${LOG_PREFIX} ${terminal ? 'permanently failed' : 'will retry'} run ${event.runId} (attempt ${event.attempts}): ${message}`,
        ),
    },
    MAX_ATTEMPTS,
  );
}

export function buildFastMemoryPage(input: {
  conversationId: string;
  conversationTitle: string | null;
  userName: string | null;
  userId: string | null;
  surface: string;
  memory: string;
  createdAt: Date;
  updatedAt: Date;
}): IngestPage {
  const title =
    input.conversationTitle ??
    `Fast conversation ${input.conversationId.slice(0, 8)}`;

  const content = [
    ...renderBrainFrontmatter({
      type: BRAIN_PAGE_TYPES.conversationMemory,
      title,
      created: input.createdAt,
      fields: [
        `roomote_conversation_id: ${input.conversationId}`,
        input.userId && `roomote_user_id: ${input.userId}`,
        input.userName && `saved_by: ${JSON.stringify(input.userName)}`,
        `surface: ${input.surface}`,
        `date: ${input.updatedAt.toISOString().slice(0, 10)}`,
        'provenance: roomote-fast-memory',
      ],
    }),
    '',
    `# ${title}`,
    '',
    '## Remembered facts',
    '',
    input.memory,
    '',
  ].join('\n');

  return {
    slug: fastConversationMemorySlug(input.conversationId),
    title,
    content: redactBrainText(content),
  };
}

async function drainOneFastMemoryBatch(connection: {
  baseUrl: string;
  token: string;
}): Promise<boolean> {
  return drainMemoryOutboxBatch<FastAgentMemoryEventRow, IngestPage>(
    {
      claim: () => claimPendingFastAgentMemoryEvents(db, CLAIM_BATCH_SIZE),
      async prepare(event) {
        const [conversation] = await db
          .select({
            title: fastAgentConversations.title,
            surface: fastAgentConversations.surface,
            userId: fastAgentConversations.userId,
            userName: users.name,
            privacy: fastAgentConversations.privacy,
          })
          .from(fastAgentConversations)
          .leftJoin(users, eq(users.id, fastAgentConversations.userId))
          .where(eq(fastAgentConversations.id, event.conversationId))
          .limit(1);

        if (!conversation) {
          await markFastAgentMemoryEvent(
            db,
            event.id,
            'skipped',
            'conversation no longer exists',
          );
          await rearmBrainPageRetirement(
            db,
            fastConversationMemorySlug(event.conversationId),
          );
          return null;
        }

        if (conversation.privacy === 'private') {
          await markFastAgentMemoryEvent(
            db,
            event.id,
            'skipped',
            'private conversation',
          );
          return null;
        }

        const page = buildFastMemoryPage({
          conversationId: event.conversationId,
          conversationTitle: conversation.title,
          userName: conversation.userName,
          userId: conversation.userId,
          surface: conversation.surface,
          memory: event.memory,
          createdAt: event.createdAt,
          updatedAt: event.updatedAt,
        });

        return {
          page,
          settledMessage: `ingested memory for conversation ${event.conversationId}`,
          supersededMessage: `conversation ${event.conversationId} gained facts mid-write; re-ingesting next tick`,
        };
      },
      write: (page) => postToBrain(page, connection),
      afterWrite: (_event, page) => rearmBrainPageRetirement(db, page.slug),
      mark: (id, status, lastError) =>
        markFastAgentMemoryEvent(db, id, status, lastError),
      release: (ids) => releaseFastAgentMemoryEvents(db, ids),
      settle: (id, revision, outcome, lastError) =>
        lastError === undefined
          ? settleFastAgentMemoryEvent(db, id, revision, outcome)
          : settleFastAgentMemoryEvent(db, id, revision, outcome, lastError),
      classifyBackpressure: (error) =>
        isBrainRateLimited(error)
          ? 'rate-limited'
          : isBrainNotReady(error)
            ? 'not-ready'
            : null,
      onSettled: (_event, prepared, result) =>
        console.log(
          `${LOG_PREFIX} ${result === 'settled' ? prepared.settledMessage : prepared.supersededMessage} (${prepared.page.slug})`,
        ),
      onBackpressure: (kind) =>
        console.log(
          `${LOG_PREFIX} ${kind === 'rate-limited' ? 'rate limited by' : 'cannot reach or embed into'} the brain; pausing conversation-memory drain until next tick`,
        ),
      onFailure: (event, terminal, message) =>
        console.warn(
          `${LOG_PREFIX} ${terminal ? 'permanently failed' : 'will retry'} conversation ${event.conversationId} (attempt ${event.attempts}): ${message}`,
        ),
    },
    MAX_ATTEMPTS,
  );
}

export async function drainOneBrainRetirementBatch(connection: {
  baseUrl: string;
  token: string;
}): Promise<boolean> {
  return drainMemoryOutboxBatch<BrainPageRetirementRow, string>(
    {
      claim: () => claimPendingBrainPageRetirements(db, CLAIM_BATCH_SIZE),
      prepare: async (retirement) => ({
        page: retirement.slug,
        settledMessage: `retired direct memory ${retirement.slug}`,
        supersededMessage: `direct memory ${retirement.slug} was rewritten while retiring; retrying next tick`,
      }),
      write: (slug) => retireBrainPage(slug, connection),
      mark: (id, status, lastError) =>
        markBrainPageRetirement(db, id, status, lastError),
      release: (ids) => releaseBrainPageRetirements(db, ids),
      settle: (id, revision, outcome, lastError) =>
        settleBrainPageRetirement(db, id, revision, outcome, lastError),
      classifyBackpressure: (error) =>
        isBrainRateLimited(error)
          ? 'rate-limited'
          : isBrainNotReady(error)
            ? 'not-ready'
            : null,
      onSettled: (_event, prepared, result) =>
        console.log(
          `${LOG_PREFIX} ${result === 'settled' ? prepared.settledMessage : prepared.supersededMessage}`,
        ),
      onBackpressure: (kind) =>
        console.log(
          `${LOG_PREFIX} ${kind === 'rate-limited' ? 'rate limited by' : 'cannot reach'} the brain; pausing direct-memory retirement until next tick`,
        ),
      onFailure: (retirement, terminal, message) =>
        console.warn(
          `${LOG_PREFIX} ${terminal ? 'permanently failed' : 'will retry'} direct-memory retirement ${retirement.slug} (attempt ${retirement.attempts}): ${message}`,
        ),
    },
    MAX_ATTEMPTS,
  );
}

const PR_FACTS_BATCH_SIZE = 500;

type PullRequestFactsCursor = { updatedAt: string; id: string };

function parsePullRequestFactsCursor(
  raw: string | null,
): PullRequestFactsCursor | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PullRequestFactsCursor>;
    const updatedAt =
      typeof parsed.updatedAt === 'string' ? new Date(parsed.updatedAt) : null;

    if (
      !updatedAt ||
      Number.isNaN(updatedAt.getTime()) ||
      typeof parsed.id !== 'string'
    ) {
      return null;
    }

    return { updatedAt: updatedAt.toISOString(), id: parsed.id };
  } catch {
    return null;
  }
}

export function getPullRequestFactsResumeCursor(
  state: { watermark: Date | null; backfillCursor: string | null } | null,
  restartFromOverlap: boolean,
): { updatedAt: Date; id: string | null } | null {
  const cursor = parsePullRequestFactsCursor(state?.backfillCursor ?? null);
  const updatedAt = cursor
    ? new Date(cursor.updatedAt)
    : (state?.watermark ?? null);

  if (!updatedAt) {
    return null;
  }

  if (restartFromOverlap) {
    return {
      updatedAt: new Date(updatedAt.getTime() - PR_FACTS_OVERLAP_MS),
      id: null,
    };
  }

  return { updatedAt, id: cursor?.id ?? null };
}

const PR_BODY_CHAR_CAP = 4_000;

export function buildPullRequestFactPage(fact: {
  repositoryFullName: string;
  prNumber: number;
  title: string;
  htmlUrl: string;
  authorLogin: string | null;
  body?: string | null;
  labels?: string[] | null;
  changedFiles?: string[] | null;
  changedFileCount?: number | null;
  filesCapped?: boolean | null;
  reviewsCapped?: boolean | null;
  additions?: number | null;
  deletions?: number | null;
  reviews?: Array<{ login: string | null; state: string }> | null;
  state: string;
  createdAtRemote: Date;
  closedAtRemote: Date | null;
  mergedAtRemote: Date | null;
}): IngestPage {
  const merged = fact.mergedAtRemote?.toISOString();
  const occurredAt =
    fact.mergedAtRemote ?? fact.closedAtRemote ?? fact.createdAtRemote;
  const labels = fact.labels ?? [];
  const body = fact.body?.trim() ?? '';
  const changedFiles = fact.changedFiles ?? [];
  const areas = [
    ...new Set(
      changedFiles.map((path) => {
        const segments = path.split('/');
        return segments.length > 1 ? segments.slice(0, 2).join('/') : '.';
      }),
    ),
  ].sort();
  const fileCount = fact.changedFileCount ?? changedFiles.length;
  const filesCapped = fact.filesCapped === true;
  const fileCountLabel = filesCapped
    ? `At least ${fileCount} files changed`
    : `${fileCount} file${fileCount === 1 ? '' : 's'} changed`;
  const lineTotals =
    fact.additions !== null && fact.additions !== undefined
      ? ` (+${fact.additions} / -${fact.deletions ?? 0}${filesCapped ? ' so far' : ''})`
      : '';
  const reviewsByState = new Map<string, string[]>();
  for (const review of fact.reviews ?? []) {
    const logins = reviewsByState.get(review.state) ?? [];
    const login = review.login ?? 'unknown';
    if (!logins.includes(login)) {
      logins.push(login);
    }
    reviewsByState.set(review.state, logins);
  }
  const approvedBy = reviewsByState.get('approved') ?? [];
  const changesRequestedBy = reviewsByState.get('changes_requested') ?? [];
  const description =
    body.length > PR_BODY_CHAR_CAP
      ? `${body.slice(0, PR_BODY_CHAR_CAP)}\n\n_Description truncated; open the pull request for the rest._`
      : body;
  const content = [
    ...renderBrainFrontmatter({
      type: BRAIN_PAGE_TYPES.pullRequest,
      title: `${fact.repositoryFullName}#${fact.prNumber}: ${fact.title}`,
      created: fact.createdAtRemote,
      fields: [
        `event_date: ${occurredAt.toISOString().slice(0, 10)}`,
        `repository: ${fact.repositoryFullName}`,
        `pr_number: ${fact.prNumber}`,
        `state: ${fact.state}`,
        fact.authorLogin && `author: ${fact.authorLogin}`,
        merged && `merged_at: ${merged}`,
        labels.length > 0 && `labels: ${JSON.stringify(labels)}`,
        changedFiles.length > 0 &&
          `changed_files: ${fileCount}${filesCapped ? '+' : ''}`,
        areas.length > 0 && `areas: ${JSON.stringify(areas)}`,
        approvedBy.length > 0 && `approved_by: ${JSON.stringify(approvedBy)}`,
        'provenance: roomote-pull-requests',
      ],
    }),
    '',
    `# ${fact.repositoryFullName}#${fact.prNumber}: ${fact.title}`,
    '',
    `${fact.state === 'merged' || merged ? 'Merged' : 'State: ' + fact.state}${merged ? ` at ${merged}` : ''}${fact.authorLogin ? ` by ${fact.authorLogin}` : ''}.`,
    ...(labels.length > 0 ? ['', `Labels: ${labels.join(', ')}`] : []),
    ...(description ? ['', '## Description', '', description] : []),
    ...(changedFiles.length > 0
      ? [
          '',
          `## Changes`,
          '',
          `${fileCountLabel}${lineTotals}${areas.length > 0 ? ` across ${areas.join(', ')}` : ''}.`,
          '',
          ...changedFiles.map((path) => `- ${path}`),
          ...(fileCount > changedFiles.length
            ? [
                `- … and ${fileCount - changedFiles.length}${filesCapped ? ' or more' : ''} more`,
              ]
            : []),
          ...(filesCapped
            ? [
                '',
                '_The provider file listing was capped; this covers the files read._',
              ]
            : []),
        ]
      : []),
    ...(approvedBy.length > 0 || changesRequestedBy.length > 0
      ? [
          '',
          '## Reviews',
          '',
          ...(approvedBy.length > 0
            ? [`- Approved by ${approvedBy.join(', ')}`]
            : []),
          ...(changesRequestedBy.length > 0
            ? [`- Changes requested by ${changesRequestedBy.join(', ')}`]
            : []),
          ...(fact.reviewsCapped === true
            ? [
                '',
                '_The provider review listing was capped; later reviewers may be missing._',
              ]
            : []),
        ]
      : []),
    '',
    fact.htmlUrl,
  ].join('\n');

  return {
    slug: `${brainNamespacePrefix('prs')}${fact.repositoryFullName}/${fact.prNumber}`,
    title: `${fact.repositoryFullName}#${fact.prNumber}: ${fact.title}`,
    content: redactBrainText(content),
  };
}

async function syncPullRequestFacts(
  connection: {
    baseUrl: string;
    token: string;
  },
  options: {
    restartFromOverlap: boolean;
  },
): Promise<{ progressed: boolean; interrupted: boolean }> {
  const state = await getBrainSyncState(db, PR_FACTS_COLLECTOR_ID);
  const cursor = getPullRequestFactsResumeCursor(
    state,
    options.restartFromOverlap,
  );

  const facts = await db
    .select({
      id: pullRequestFacts.id,
      repositoryFullName: pullRequestFacts.repositoryFullName,
      prNumber: pullRequestFacts.prNumber,
      title: pullRequestFacts.title,
      htmlUrl: pullRequestFacts.htmlUrl,
      authorLogin: pullRequestFacts.authorLogin,
      body: pullRequestFacts.body,
      labels: pullRequestFacts.labels,
      changedFiles: pullRequestFacts.changedFiles,
      changedFileCount: pullRequestFacts.changedFileCount,
      filesCapped: pullRequestFacts.filesCapped,
      reviewsCapped: pullRequestFacts.reviewsCapped,
      additions: pullRequestFacts.additions,
      deletions: pullRequestFacts.deletions,
      reviews: pullRequestFacts.reviews,
      state: pullRequestFacts.state,
      createdAtRemote: pullRequestFacts.createdAtRemote,
      closedAtRemote: pullRequestFacts.closedAtRemote,
      mergedAtRemote: pullRequestFacts.mergedAtRemote,
      updatedAt: pullRequestFacts.updatedAt,
    })
    .from(pullRequestFacts)
    .where(
      cursor
        ? cursor.id
          ? or(
              gt(pullRequestFacts.updatedAt, cursor.updatedAt),
              and(
                eq(pullRequestFacts.updatedAt, cursor.updatedAt),
                gt(pullRequestFacts.id, cursor.id),
              ),
            )
          : gte(pullRequestFacts.updatedAt, cursor.updatedAt)
        : undefined,
    )
    .orderBy(pullRequestFacts.updatedAt, pullRequestFacts.id)
    .limit(PR_FACTS_BATCH_SIZE);

  if (facts.length === 0) {
    return { progressed: false, interrupted: false };
  }

  let ingested = 0;

  for (const fact of facts) {
    try {
      await postToBrain(buildPullRequestFactPage(fact), connection);
      ingested++;
    } catch (error) {
      console.warn(
        `${LOG_PREFIX} PR fact sync failed for ${fact.repositoryFullName}#${fact.prNumber}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        progressed: false,
        interrupted: isBrainRateLimited(error) || isBrainNotReady(error),
      };
    }
  }

  const last = facts.at(-1)!;
  await upsertBrainSyncState(db, PR_FACTS_COLLECTOR_ID, {
    watermark: last.updatedAt,
    backfillCursor: JSON.stringify({
      updatedAt: last.updatedAt.toISOString(),
      id: last.id,
    } satisfies PullRequestFactsCursor),
  });

  if (ingested > 0) {
    console.log(
      `${LOG_PREFIX} synced ${ingested} pull request facts into the brain`,
    );
  }

  return {
    progressed: facts.length === PR_FACTS_BATCH_SIZE,
    interrupted: false,
  };
}
