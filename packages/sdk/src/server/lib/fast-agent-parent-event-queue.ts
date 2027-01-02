import { createHash } from 'node:crypto';

import { Queue } from 'bullmq';

import {
  acquireFastAgentTurnLock,
  FastAgentSessionStoppedError,
  findFastAgentDurableRetryScheduledError,
  findTerminalFastAgentInferenceFailure,
  postFastAgentAbandonedSetupTurnNotice,
  publishFastAgentSessionRefresh,
  settleDiscardedFastAgentTurns,
  type FastAgentTurnLockHandle,
} from '@roomote/cloud-agents/server';
import {
  and,
  asc,
  count,
  db,
  eq,
  fastAgentMessages,
  fastAgentParentEvents,
  getSetupTurnsClosedAt,
  gt,
  isNull,
  lt,
  lte,
  ne,
  or,
  recordCustomAutomationRunOutcome,
  recordSessionWakeupOutcome,
  sql,
  taskRuns,
} from '@roomote/db/server';
import { getRedis } from '@roomote/redis';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  RunStatus,
  exitedRunStatuses,
  formatErrorForLog,
  formatSingleLineLog,
  isClosedSetupEvent,
  isSetupOwnedEvent,
  type FastAgentParent,
  type FastAgentHumanFollowUpEvent,
} from '@roomote/types';

import {
  buildEventClientMessageSeed,
  deliverFastAgentParentEventWithLock,
  FastAgentParentEventDeliveryError,
  type FastAgentParentEvent,
} from './fast-agent-parent-event';
import { sanitizeFastAgentParentEventJson } from './fast-agent-parent-event-json';
import { retryFastAgentStartup } from './task-runs/fast-agent-startup-retry';
import { claimArtifactNotificationDelivery } from './artifacts/artifact-notification-claim';

export const FAST_AGENT_PARENT_EVENT_QUEUE_NAME = 'fast-agent-parent-events';
const MAX_DIAGNOSTIC_DURATION_MS = 24 * 60 * 60 * 1_000;

export const FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS = 20;
export const FAST_AGENT_PARENT_EVENT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1_000;
const RETRY_BACKOFF_BASE_MS = 30_000;
const RETRY_BACKOFF_MAX_MS = 2 * 60 * 60 * 1_000;

export function getFastAgentParentEventRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 20));
  return Math.min(RETRY_BACKOFF_BASE_MS * 2 ** exponent, RETRY_BACKOFF_MAX_MS);
}
const parentEventWakeBindings = new WeakMap<
  FastAgentTurnLockHandle,
  Set<string>
>();

function boundedDurationMs(startedAtMs: number): number {
  return Math.min(
    MAX_DIAGNOSTIC_DURATION_MS,
    Math.max(0, Date.now() - startedAtMs),
  );
}

export type FastAgentParentEventQueueRequest = {
  conversationId: string;
  eventKey: string;
};

function buildSetupDiscoveryCompletedEvent(
  event: FastAgentHumanFollowUpEvent,
): FastAgentHumanFollowUpEvent | null {
  if (!event.setupContext) return null;
  const snapshot = JSON.parse(event.setupContext.setupSnapshot) as Record<
    string,
    unknown
  >;
  const discovery =
    snapshot.integrationDiscovery &&
    typeof snapshot.integrationDiscovery === 'object' &&
    !Array.isArray(snapshot.integrationDiscovery)
      ? (snapshot.integrationDiscovery as Record<string, unknown>)
      : {};
  const nextSnapshot = {
    ...snapshot,
    integrationDiscovery: { ...discovery, completed: true },
  };
  const eventId = `${event.eventId}:integration-discovery-completed`;
  return {
    type: 'human_follow_up',
    eventId,
    currentMessageId: eventId,
    userId: event.userId,
    question: `<platform_event>${JSON.stringify({
      type: 'setup_state_changed',
      snapshot: nextSnapshot,
      changes: [{ type: 'integration_discovery_completed' }],
    })}</platform_event>`,
    turnSource: 'platform_event',
    platformEventKind: 'setup',
    platformEventVisibility: 'required',
    setupSession: true,
    setupContext: {
      ...event.setupContext,
      setupSnapshot: JSON.stringify(nextSnapshot),
    },
  };
}
type FastAgentPullRequestOpenedEvent = Extract<
  FastAgentParentEvent,
  { type: 'pull_request_opened' }
>;

export class FastAgentParentBusyError extends Error {
  constructor() {
    super('Fast parent conversation is busy; retry the durable queue later.');
    this.name = 'FastAgentParentBusyError';
  }
}

let fastAgentParentEventQueue: Queue<FastAgentParentEventQueueRequest> | null =
  null;
const EXITED_RUN_STATUSES = new Set<RunStatus>(exitedRunStatuses);

function getFastAgentParentEventQueue() {
  fastAgentParentEventQueue ??= new Queue<FastAgentParentEventQueueRequest>(
    FAST_AGENT_PARENT_EVENT_QUEUE_NAME,
    {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    },
  );
  return fastAgentParentEventQueue;
}

export function buildFastAgentParentEventKey(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
}): string {
  const hash = createHash('sha256')
    .update(params.parent.sessionId)
    .update('\0')
    .update(buildEventClientMessageSeed(params.event));
  if (
    params.event.type === 'automation_triggered' &&
    params.event.launchClaimedAt
  ) {
    hash.update('\0').update(params.event.launchClaimedAt);
  }
  return hash.digest('hex');
}

type FastAgentParentEventAdmission = {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  eventKey: string;
};

export function normalizeFastAgentParentEvent(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
}): FastAgentParentEventAdmission {
  const parent = sanitizeFastAgentParentEventJson(
    params.parent,
  ) as FastAgentParent;
  const event = sanitizeFastAgentParentEventJson(
    params.event,
  ) as FastAgentParentEvent;
  return {
    parent,
    event,
    eventKey: buildFastAgentParentEventKey({ parent, event }),
  };
}

async function addWakeupJob(request: FastAgentParentEventQueueRequest) {
  await getFastAgentParentEventQueue().add('deliver', request, {
    jobId: request.eventKey,
  });
}

export async function wakeFastAgentParentEventNow(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  await addWakeupJob(request);
}

async function wakeFastAgentParentEventAfterRelease(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  await getFastAgentParentEventQueue().add('deliver', request, {
    jobId: `${request.eventKey}-release-${Date.now()}`,
  });
}

export async function wakeFastAgentParentEventAt(
  request: FastAgentParentEventQueueRequest,
  retryAt: Date,
): Promise<void> {
  await getFastAgentParentEventQueue().add('deliver', request, {
    jobId: `${request.eventKey}-retry-${retryAt.getTime()}`,
    delay: Math.max(0, retryAt.getTime() - Date.now()),
  });
}

function wakeFastAgentParentEvent(request: FastAgentParentEventQueueRequest) {
  void addWakeupJob(request).catch((error) => {
    console.error(
      `[FastAgentParentEventQueue] Persisted ${request.eventKey}, but its immediate wakeup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

export async function enqueueFastAgentParentEvent(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  retryTaskStartRunId?: number;
}): Promise<{ eventKey: string; queued: true }> {
  const { parent, event, eventKey } = normalizeFastAgentParentEvent(params);
  const admissionStartedAt = Date.now();
  await db
    .insert(fastAgentParentEvents)
    .values({
      conversationId: parent.sessionId,
      eventKey,
      parent,
      event,
      retryTaskStartRunId: params.retryTaskStartRunId,
    })
    .onConflictDoNothing({ target: fastAgentParentEvents.eventKey });

  if (event.type === 'child_message') {
    const admittedAtMs = event.admittedAtMs ?? Date.now();
    const turnId = buildEventClientMessageSeed(event);
    const eventId = `${turnId}:user`;
    await db
      .insert(fastAgentMessages)
      .values({
        conversationId: parent.sessionId,
        eventId,
        turnId,
        turnSeq: 0,
        ts: admittedAtMs,
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolResult,
        role: 'tool',
        contentBlocks: [{ type: 'text', text: event.message }],
        metadata: {
          visibleInTranscript: true,
          taskReportAdmittedAtMs: admittedAtMs,
        },
        payload: {
          toolName: 'receive_task_report',
          toolCallId: eventId,
          status: 'completed',
          rawInput: {
            taskId: event.taskId,
            runId: event.runId,
            messageId: event.messageId,
            purpose: event.purpose,
          },
          output: event.message,
        },
        source: parent.conversation.surface,
      })
      .onConflictDoNothing({
        target: [fastAgentMessages.conversationId, fastAgentMessages.eventId],
      });
    void publishFastAgentSessionRefresh(parent.sessionId, {
      type: 'task_report_admitted',
      eventId,
      taskId: event.taskId,
      admittedAtMs,
    });
  }

  wakeFastAgentParentEvent({
    conversationId: parent.sessionId,
    eventKey,
  });

  console.info(
    formatSingleLineLog('[FastAgentParentEventQueue] Event admitted.', {
      eventKey,
      eventType: event.type,
      purpose: event.type === 'child_message' ? event.purpose : undefined,
      admissionDurationMs: boundedDurationMs(admissionStartedAt),
    }),
  );

  return { eventKey, queued: true };
}

export function wakeFastAgentParentEventsOnTurnRelease(
  turnLock: FastAgentTurnLockHandle,
  conversationId: string,
): void {
  const boundConversationIds =
    parentEventWakeBindings.get(turnLock) ?? new Set<string>();
  if (boundConversationIds.has(conversationId)) return;
  boundConversationIds.add(conversationId);
  parentEventWakeBindings.set(turnLock, boundConversationIds);

  const previous = turnLock.afterRelease;
  turnLock.afterRelease = async () => {
    await previous?.();
    const row = await getNextPendingEvent(conversationId);
    if (!row) return;
    await wakeFastAgentParentEventAfterRelease({
      conversationId,
      eventKey: row.eventKey,
    });
  };
}

export async function enqueueFastAgentParentEventForRun(params: {
  parent: FastAgentParent;
  event: FastAgentPullRequestOpenedEvent;
  runId: number;
}): Promise<{ eventKey: string; queued: boolean }> {
  const { parent, event, eventKey } = normalizeFastAgentParentEvent(params);
  const queued = await db.transaction(async (tx) => {
    const [run] = await tx
      .select({ status: taskRuns.status })
      .from(taskRuns)
      .where(eq(taskRuns.id, params.runId))
      .limit(1)
      .for('update');
    if (!run || EXITED_RUN_STATUSES.has(run.status)) {
      return false;
    }

    await tx
      .insert(fastAgentParentEvents)
      .values({
        conversationId: parent.sessionId,
        eventKey,
        parent,
        event,
      })
      .onConflictDoNothing({ target: fastAgentParentEvents.eventKey });
    return true;
  });

  if (queued) {
    wakeFastAgentParentEvent({
      conversationId: parent.sessionId,
      eventKey,
    });
  }
  return { eventKey, queued };
}

function pendingPredicate(conversationId?: string) {
  return and(
    ...(conversationId
      ? [eq(fastAgentParentEvents.conversationId, conversationId)]
      : []),
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    or(
      isNull(fastAgentParentEvents.claimedUntil),
      lt(fastAgentParentEvents.claimedUntil, new Date()),
    ),
    or(
      isNull(fastAgentParentEvents.retryAt),
      lte(fastAgentParentEvents.retryAt, new Date()),
    ),
  );
}

function scheduledRetryPredicate() {
  return and(
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    gt(fastAgentParentEvents.retryAt, new Date()),
  );
}

function parkedHeadPredicate() {
  return and(
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    isNull(fastAgentParentEvents.admission),
    gt(fastAgentParentEvents.retryAt, new Date()),
  );
}

async function getNextPendingEvent(conversationId: string) {
  const next = await db.query.fastAgentParentEvents.findFirst({
    where: pendingPredicate(conversationId),
    orderBy: [
      asc(fastAgentParentEvents.createdAt),
      asc(fastAgentParentEvents.id),
    ],
  });
  if (!next) return undefined;

  const heldBy = await db
    .select({ id: fastAgentParentEvents.id })
    .from(fastAgentParentEvents)
    .where(
      and(
        eq(fastAgentParentEvents.conversationId, conversationId),
        parkedHeadPredicate(),
        lte(fastAgentParentEvents.createdAt, next.createdAt),
        ne(fastAgentParentEvents.id, next.id),
      ),
    );
  return heldBy.length > 0 ? undefined : next;
}

function isFastAgentParentEvent(value: unknown): value is FastAgentParentEvent {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string',
  );
}

async function buildRetryTaskStart(
  runId: number | null,
  parent: FastAgentParent,
) {
  if (runId === null) return undefined;
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });
  return run ? () => retryFastAgentStartup(run, parent) : undefined;
}

function getAbandonReason(row: {
  attempts: number;
  createdAt: Date | string | null;
}): string | null {
  if (row.attempts >= FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS) {
    return `Gave up after ${row.attempts} delivery attempts.`;
  }
  const createdAtMs =
    row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : row.createdAt
        ? Date.parse(row.createdAt)
        : Number.NaN;
  if (
    row.attempts > 0 &&
    Number.isFinite(createdAtMs) &&
    Date.now() - createdAtMs > FAST_AGENT_PARENT_EVENT_MAX_AGE_MS
  ) {
    return `Gave up after ${row.attempts} delivery attempts over more than ${Math.round(FAST_AGENT_PARENT_EVENT_MAX_AGE_MS / 3_600_000)} hours.`;
  }
  return null;
}

async function isStillPending(id: string): Promise<boolean> {
  const row = await db.query.fastAgentParentEvents.findFirst({
    where: eq(fastAgentParentEvents.id, id),
    columns: { deliveredAt: true, discardedAt: true },
  });
  return Boolean(row) && !row!.deliveredAt && !row!.discardedAt;
}

async function markDelivered(id: string) {
  await db
    .update(fastAgentParentEvents)
    .set({ deliveredAt: new Date(), lastError: null, updatedAt: new Date() })
    .where(eq(fastAgentParentEvents.id, id));
}

async function markDiscarded(id: string, error: unknown) {
  await db
    .update(fastAgentParentEvents)
    .set({
      discardedAt: new Date(),
      lastError: error instanceof Error ? error.message : String(error),
      updatedAt: new Date(),
    })
    .where(eq(fastAgentParentEvents.id, id));
}

function getAutomationOutcomeIdentity(
  event: FastAgentParentEvent,
): { id: string; lastRunAt: Date; launchClaimedAt?: Date } | null {
  if (event.type !== 'automation_triggered') return null;

  const prefix = `${event.automationId}:`;
  if (!event.eventId.startsWith(prefix)) return null;

  if (event.trigger === 'webhook') {
    if (!event.eventId.startsWith(`${prefix}webhook:`)) return null;
  }

  const occurrenceAt = event.occurrenceAt
    ? new Date(event.occurrenceAt)
    : event.trigger === 'webhook'
      ? new Date()
      : new Date(event.eventId.slice(prefix.length));
  if (Number.isNaN(occurrenceAt.getTime())) return null;

  if (event.trigger === 'webhook') {
    return { id: event.automationId, lastRunAt: occurrenceAt };
  }

  const launchClaimedAt = new Date(
    event.launchClaimedAt ?? event.eventId.slice(prefix.length),
  );
  if (Number.isNaN(launchClaimedAt.getTime())) return null;

  return { id: event.automationId, launchClaimedAt, lastRunAt: occurrenceAt };
}

async function finalizeAutomationLaunch(
  event: FastAgentParentEvent,
  status: 'succeeded' | 'failed',
  error?: unknown,
) {
  const outcomeIdentity = getAutomationOutcomeIdentity(event);
  if (!outcomeIdentity) return;

  await recordCustomAutomationRunOutcome(db, {
    ...outcomeIdentity,
    status,
    ...(status === 'failed'
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  });
}

async function finalizeScheduledWakeup(
  event: FastAgentParentEvent,
  status: 'succeeded' | 'failed',
  error?: unknown,
) {
  if (event.type !== 'scheduled_wakeup') return;

  await recordSessionWakeupOutcome({
    id: event.wakeupId,
    status,
    ...(status === 'failed'
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  });
}

async function reportAbandonedSetupTurn(
  conversationId: string,
  event: FastAgentParentEvent,
): Promise<void> {
  if (
    event.type !== 'human_follow_up' ||
    !event.setupSession ||
    event.turnSource !== 'platform_event'
  ) {
    return;
  }
  try {
    await postFastAgentAbandonedSetupTurnNotice({
      sessionId: conversationId,
      turnId: event.currentMessageId,
    });
  } catch (error) {
    console.error(
      `[FastAgentParentEventQueue] Failed to report abandoned setup turn ${event.currentMessageId}: ${formatErrorForLog(error)}`,
    );
  }
}

async function isClosedSetupRow(
  conversationId: string,
  event: FastAgentParentEvent,
): Promise<boolean> {
  if (event.type !== 'human_follow_up' || !isSetupOwnedEvent(event)) {
    return false;
  }
  return isClosedSetupEvent(event, await getSetupTurnsClosedAt(conversationId));
}

async function discardClosedSetupRow(
  conversationId: string,
  { id, admission }: { id: string; admission: 'inline' | null },
): Promise<void> {
  console.info(
    `[FastAgentParentEventQueue] Discarding setup turn ${id}: setup left guided mode.`,
  );
  await markDiscarded(id, 'Setup left guided mode.');
  if (admission !== 'inline') return;
  try {
    await settleDiscardedFastAgentTurns(conversationId);
  } catch (error) {
    console.error(
      `[FastAgentParentEventQueue] Failed to settle the session after discarding setup turn ${id}: ${formatErrorForLog(error)}`,
    );
  }
}

export async function drainFastAgentParentEvents(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  const first = await getNextPendingEvent(request.conversationId);
  if (!first) return;

  const parent = first.parent;
  if (parent.sessionId !== request.conversationId) {
    await markDiscarded(first.id, 'Queued parent identity did not match.');
    return drainFastAgentParentEvents(request);
  }

  const turnLock = await acquireFastAgentTurnLock({
    conversation: parent.conversation,
    maxWaitMs: 0,
  });
  if (!turnLock) {
    throw new FastAgentParentBusyError();
  }

  const queueWaitMs =
    first.createdAt instanceof Date
      ? boundedDurationMs(first.createdAt.getTime())
      : undefined;
  console.info(
    formatSingleLineLog('[FastAgentParentEventQueue] Drain acquired.', {
      eventKey: first.eventKey,
      eventType: isFastAgentParentEvent(first.event)
        ? first.event.type
        : 'invalid',
      queueWaitMs,
      attempts: first.attempts,
    }),
  );

  try {
    for (;;) {
      const row = await getNextPendingEvent(request.conversationId);
      if (!row) return;
      if (turnLock.signal.aborted) throw new FastAgentParentBusyError();
      if (
        row.parent.sessionId !== request.conversationId ||
        !isFastAgentParentEvent(row.event)
      ) {
        await markDiscarded(row.id, 'Queued Fast parent event was invalid.');
        continue;
      }

      if (await isClosedSetupRow(request.conversationId, row.event)) {
        await discardClosedSetupRow(request.conversationId, row);
        continue;
      }

      const abandonReason = getAbandonReason(row);
      if (abandonReason) {
        const abandonError = new Error(
          row.lastError
            ? `${abandonReason} Last error: ${row.lastError}`
            : abandonReason,
        );
        console.error(
          `[FastAgentParentEventQueue] Abandoning event ${row.id}: ${abandonError.message}`,
        );
        await finalizeAutomationLaunch(row.event, 'failed', abandonError);
        await finalizeScheduledWakeup(row.event, 'failed', abandonError);
        await reportAbandonedSetupTurn(request.conversationId, row.event);
        await markDiscarded(row.id, abandonError);
        continue;
      }

      if (row.event.type === 'artifact_published') {
        const event = row.event;
        const claim = await db.transaction((tx) =>
          claimArtifactNotificationDelivery(tx, event.runId, event.artifact.id),
        );
        if (claim.status === 'already_delivered') {
          await markDelivered(row.id);
          continue;
        }
        if (claim.status === 'in_progress') {
          await db
            .update(fastAgentParentEvents)
            .set({ claimedUntil: claim.retryAt, updatedAt: new Date() })
            .where(eq(fastAgentParentEvents.id, row.id));
          await wakeFastAgentParentEventAt(
            { conversationId: request.conversationId, eventKey: row.eventKey },
            claim.retryAt,
          ).catch(() => {});
          return;
        }
      }

      const [attempt] = await db
        .update(fastAgentParentEvents)
        .set({
          attempts: sql`${fastAgentParentEvents.attempts} + 1`,
          lastError: null,
          ...(row.admission === 'inline' ? {} : { retryAt: null }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fastAgentParentEvents.id, row.id),
            isNull(fastAgentParentEvents.deliveredAt),
            isNull(fastAgentParentEvents.discardedAt),
          ),
        )
        .returning({ id: fastAgentParentEvents.id });
      if (!attempt) continue;

      if (await isClosedSetupRow(request.conversationId, row.event)) {
        await discardClosedSetupRow(request.conversationId, row);
        continue;
      }

      try {
        const retryTaskStart = await buildRetryTaskStart(
          row.retryTaskStartRunId,
          row.parent,
        );
        const wakeRequest = {
          conversationId: request.conversationId,
          eventKey: row.eventKey,
        };
        const durableSetupEvent =
          row.event.type === 'human_follow_up' && row.event.setupContext
            ? row.event
            : null;
        if (row.admission === 'inline') {
          turnLock.durableRowId = row.id;
          turnLock.durableResume = () =>
            wakeFastAgentParentEventNow(wakeRequest);
        }
        await deliverFastAgentParentEventWithLock(
          {
            parent: row.parent,
            event: row.event,
            ...(retryTaskStart ? { retryTaskStart } : {}),
            ...(row.admission === 'inline'
              ? {
                  ...(row.retryAt
                    ? { resumedAfterInferenceRetry: true }
                    : { resumedAfterInterruption: true }),
                  durableAdmission: {
                    eventId: row.id,
                    inferenceRetries: row.inferenceRetries,
                  },
                  requestDurableResume: () =>
                    wakeFastAgentParentEventNow(wakeRequest),
                  requestDurableRetry: (retryAt: Date) =>
                    wakeFastAgentParentEventAt(wakeRequest, retryAt),
                }
              : {}),
            ...(durableSetupEvent
              ? {
                  onSetupIntegrationDiscoveryCompleted: async () => {
                    const continuation =
                      buildSetupDiscoveryCompletedEvent(durableSetupEvent);
                    if (!continuation) return;
                    await enqueueFastAgentParentEvent({
                      parent: row.parent,
                      event: continuation,
                    });
                  },
                }
              : {}),
          },
          turnLock,
        );
        if (row.admission === 'inline') {
          if (await isStillPending(row.id)) {
            console.warn(
              `[FastAgentParentEventQueue] Resumed Fast turn ${row.id} handed itself back to the queue; leaving it pending.`,
            );
            return;
          }
          continue;
        }
        await finalizeAutomationLaunch(row.event, 'succeeded');
        await finalizeScheduledWakeup(row.event, 'succeeded');
        await markDelivered(row.id);
      } catch (error) {
        if (findFastAgentDurableRetryScheduledError(error)) {
          console.info(
            `[FastAgentParentEventQueue] Resumed Fast turn ${row.id} parked itself for a scheduled retry.`,
          );
          return;
        }
        const deliveryError =
          error instanceof FastAgentParentEventDeliveryError ? error : null;
        const stopReason: unknown = turnLock.signal.reason;
        if (
          stopReason instanceof FastAgentSessionStoppedError &&
          (row.admission === 'inline' || !deliveryError?.replyPosted)
        ) {
          if (row.admission !== 'inline') {
            await finalizeAutomationLaunch(row.event, 'failed', stopReason);
            await finalizeScheduledWakeup(row.event, 'failed', stopReason);
            await markDiscarded(row.id, stopReason);
          } else if (await isStillPending(row.id)) {
            await markDiscarded(row.id, stopReason);
          }
          continue;
        }
        if (deliveryError?.replyPosted) {
          await finalizeAutomationLaunch(row.event, 'succeeded');
          await finalizeScheduledWakeup(row.event, 'succeeded');
          await markDelivered(row.id);
          continue;
        }
        if (deliveryError?.permanent) {
          await finalizeAutomationLaunch(row.event, 'failed', deliveryError);
          await finalizeScheduledWakeup(row.event, 'failed', deliveryError);
          await markDiscarded(row.id, deliveryError);
          continue;
        }

        const inferenceFailure = findTerminalFastAgentInferenceFailure(error);
        if (inferenceFailure) {
          console.error(
            `[FastAgentParentEventQueue] Event ${row.id} cannot succeed on retry (${inferenceFailure.reason}); discarding.`,
          );
          await finalizeAutomationLaunch(row.event, 'failed', error);
          await finalizeScheduledWakeup(row.event, 'failed', error);
          await markDiscarded(row.id, error);
          continue;
        }

        const lastError =
          error instanceof Error ? error.message : String(error);
        if (row.admission === 'inline') {
          await db
            .update(fastAgentParentEvents)
            .set({ lastError, updatedAt: new Date() })
            .where(eq(fastAgentParentEvents.id, row.id));
          throw error;
        }

        const retryAt = new Date(
          Date.now() + getFastAgentParentEventRetryDelayMs(row.attempts + 1),
        );
        console.error(
          `[FastAgentParentEventQueue] Event ${row.id} failed (attempt ${row.attempts + 1}); next attempt at ${retryAt.toISOString()}: ${lastError}`,
        );
        await db
          .update(fastAgentParentEvents)
          .set({ lastError, retryAt, updatedAt: new Date() })
          .where(eq(fastAgentParentEvents.id, row.id));
        await wakeFastAgentParentEventAt(
          { conversationId: request.conversationId, eventKey: row.eventKey },
          retryAt,
        ).catch((wakeError) => {
          console.warn(
            `[FastAgentParentEventQueue] Failed to schedule retry wakeup for ${row.id}: ${wakeError instanceof Error ? wakeError.message : String(wakeError)}`,
          );
        });
        return;
      } finally {
        delete turnLock.durableRowId;
        delete turnLock.durableResume;
      }
    }
  } finally {
    await turnLock().catch(() => {});
  }
}

const queueEligibleSince = () => sql`GREATEST(
  ${fastAgentParentEvents.createdAt},
  ${fastAgentParentEvents.updatedAt},
  COALESCE(${fastAgentParentEvents.claimedUntil}, ${fastAgentParentEvents.createdAt}),
  COALESCE(${fastAgentParentEvents.retryAt}, ${fastAgentParentEvents.createdAt})
)`;

export async function countOverdueQueuedFastAgentParentEvents(
  olderThan: Date,
): Promise<number> {
  const olderThanParam = sql`${olderThan.toISOString()}::timestamp`;
  const nowParam = sql`${new Date().toISOString()}::timestamp`;
  const [row] = await db
    .select({ count: count() })
    .from(fastAgentParentEvents)
    .where(
      and(
        pendingPredicate(),
        sql`${queueEligibleSince()} < ${olderThanParam}`,
        sql`NOT EXISTS (
          SELECT 1 FROM fast_agent_parent_events AS head
          WHERE head.conversation_id = ${fastAgentParentEvents.conversationId}
            AND head.id <> ${fastAgentParentEvents.id}
            AND head.delivered_at IS NULL
            AND head.discarded_at IS NULL
            AND head.admission IS NULL
            AND head.retry_at > ${nowParam}
            AND head.created_at <= ${fastAgentParentEvents.createdAt}
        )`,
      ),
    );
  return row?.count ?? 0;
}

export async function recoverPendingFastAgentParentEvents(): Promise<number> {
  const rows = await db
    .select({
      conversationId: fastAgentParentEvents.conversationId,
      eventKey: fastAgentParentEvents.eventKey,
    })
    .from(fastAgentParentEvents)
    .where(pendingPredicate())
    .orderBy(
      asc(fastAgentParentEvents.createdAt),
      asc(fastAgentParentEvents.id),
    );

  for (const row of rows) {
    await addWakeupJob(row);
  }

  const scheduled = await db
    .select({
      conversationId: fastAgentParentEvents.conversationId,
      eventKey: fastAgentParentEvents.eventKey,
      retryAt: fastAgentParentEvents.retryAt,
    })
    .from(fastAgentParentEvents)
    .where(scheduledRetryPredicate());
  for (const row of scheduled) {
    await wakeFastAgentParentEventAt(
      { conversationId: row.conversationId, eventKey: row.eventKey },
      row.retryAt!,
    );
  }
  return rows.length;
}
