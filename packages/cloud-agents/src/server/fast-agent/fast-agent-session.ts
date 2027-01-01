import type { ModelMessage } from 'ai';
import {
  type ChatInitiationOrder,
  and,
  desc,
  db,
  eq,
  inArray,
  isTaskRunFollowUpCandidate,
  isChatInitiationProvider,
  isNull,
  recordUserChatInitiationProvider,
  taskRuns,
  tasks,
} from '@roomote/db/server';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  MEMORY_SAVED_EVENT_TEXT,
  formatErrorForLog,
  type FastAgentConversationOwner,
  type ReasoningEffort,
  type RunStatus,
  type TaskSurface,
  type TaskTrigger,
} from '@roomote/types';
import { captureUserStartedSessionCreated } from '../session-telemetry';
import type { FastAgentConversation } from './fast-agent-conversation';
import { fastAgentConversationRepository } from './fast-agent-conversation-repository';
import type {
  FastAgentMessageUpsertResult,
  FastAgentMessageWrite,
} from './fast-agent-conversation-repository';

type FastAgentSessionRecord = {
  id: string;
  userId: string | null;
  owner: FastAgentConversationOwner;
  privacy?: 'shared' | 'private';
  privateOwnerUserId?: string | null;
  title: string | null;
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
  conversation: FastAgentConversation;
  compatibilityMessages: ModelMessage[];
  openCodeSessionId: string | null;
  created: boolean;
};

export type FastAgentActiveTask = {
  taskId: string;
  title?: string;
  status?: RunStatus;
};

export async function getOrCreateFastAgentSession({
  owner,
  userId,
  conversation,
  sessionId,
  initialTitle,
  privacy,
  initialModel,
  initialReasoningEffort,
  chatInitiationOrder,
  userInitiated,
}: {
  owner?: FastAgentConversationOwner;
  userId?: string;
  conversation: FastAgentConversation;
  /** Session to bind a newly created conversation to; see the repository. */
  sessionId?: string;
  /** Title to seed only when this call creates the conversation. */
  initialTitle?: string;
  /** Creation value or explicit assertion; omission preserves an existing mode. */
  privacy?: 'shared' | 'private';
  initialModel?: string;
  initialReasoningEffort?: ReasoningEffort;
  /** Human turn start order; records the provider only for a new Session. */
  chatInitiationOrder?: ChatInitiationOrder;
  /** Origin supplied only when this call represents a person's request to start a Session. */
  userInitiated?: { surface: TaskSurface; trigger: TaskTrigger };
}): Promise<FastAgentSessionRecord> {
  const session = await fastAgentConversationRepository.getOrCreate({
    ...(owner ? { owner } : {}),
    ...(userId ? { userId } : {}),
    conversation,
    ...(sessionId ? { sessionId } : {}),
    ...(initialTitle ? { initialTitle } : {}),
    ...(privacy ? { privacy } : {}),
    ...(initialModel !== undefined ? { initialModel } : {}),
    ...(initialReasoningEffort !== undefined ? { initialReasoningEffort } : {}),
  });
  if (
    chatInitiationOrder &&
    session.created &&
    userId &&
    isChatInitiationProvider(conversation.surface)
  ) {
    await recordUserChatInitiationProvider(
      userId,
      conversation.surface,
      chatInitiationOrder,
    ).catch((error) => {
      console.warn(
        `[Fast Agent] Failed to record chat initiation provider: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
  if (
    userInitiated &&
    session.created &&
    !sessionId &&
    session.userId &&
    session.conversation.surface !== 'automation'
  ) {
    captureUserStartedSessionCreated({
      userId: session.userId,
      surface: userInitiated.surface,
      trigger: userInitiated.trigger,
    });
  }
  return session;
}

export async function hasFastAgentSession(
  conversation: FastAgentConversation,
): Promise<boolean> {
  return fastAgentConversationRepository.exists(conversation);
}

export async function getFastAgentSessionOwner(
  conversation: FastAgentConversation,
): Promise<FastAgentConversationOwner | null> {
  const session =
    await fastAgentConversationRepository.findByConversation(conversation);
  return session?.owner ?? null;
}

export async function getActiveFastAgentTasks(
  sessionId: string,
): Promise<FastAgentActiveTask[]> {
  const lookupIds =
    await fastAgentConversationRepository.getLookupIds(sessionId);
  const latestRunPerTask = db.$with('latest_fast_agent_task_runs').as(
    db
      .selectDistinctOn([taskRuns.taskId], {
        runId: taskRuns.id,
        createdAt: taskRuns.createdAt,
        taskId: taskRuns.taskId,
        title: tasks.title,
        status: taskRuns.status,
        canceledAt: taskRuns.canceledAt,
        snapshotId: taskRuns.snapshotId,
        snapshotCreatedAt: taskRuns.snapshotCreatedAt,
        snapshotFailedAt: taskRuns.snapshotFailedAt,
        vendor: taskRuns.vendor,
      })
      .from(taskRuns)
      .innerJoin(tasks, eq(tasks.id, taskRuns.taskId))
      .where(
        and(
          inArray(taskRuns.fastAgentSessionId, lookupIds),
          isNull(tasks.deletedAt),
        ),
      )
      .orderBy(taskRuns.taskId, desc(taskRuns.createdAt), desc(taskRuns.id)),
  );

  return db
    .with(latestRunPerTask)
    .select({
      taskId: latestRunPerTask.taskId,
      title: latestRunPerTask.title,
      status: latestRunPerTask.status,
    })
    .from(latestRunPerTask)
    .where(
      isTaskRunFollowUpCandidate({
        status: latestRunPerTask.status,
        canceledAt: latestRunPerTask.canceledAt,
        snapshotId: latestRunPerTask.snapshotId,
        snapshotCreatedAt: latestRunPerTask.snapshotCreatedAt,
        snapshotFailedAt: latestRunPerTask.snapshotFailedAt,
        vendor: latestRunPerTask.vendor,
      }),
    )
    .orderBy(desc(latestRunPerTask.createdAt));
}

export async function appendFastAgentVisibleMessages({
  sessionId,
  messages,
}: {
  sessionId: string;
  messages: ModelMessage[];
}): Promise<void> {
  if (messages.length === 0) {
    return;
  }

  await fastAgentConversationRepository.appendVisibleMessages({
    conversationId: sessionId,
    messages,
  });
}

export async function upsertFastAgentMessage({
  sessionId,
  message,
  insertOnly,
}: {
  sessionId: string;
  message: FastAgentMessageWrite;
  insertOnly?: boolean;
}): Promise<FastAgentMessageUpsertResult> {
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fastAgentConversationRepository.upsertMessage({
        conversationId: sessionId,
        message,
        insertOnly,
      });
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

export async function appendFastAgentMemorySavedEvent({
  sessionId,
  turnId,
  memories,
}: {
  sessionId: string;
  turnId: string;
  memories: string[];
}): Promise<void> {
  await upsertFastAgentMessage({
    sessionId,
    insertOnly: true,
    message: {
      eventId: `${turnId}:memory-saved`,
      turnId,
      turnSeq: 2_000_000_001,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.MemorySaved,
      role: 'system',
      contentBlocks: [{ type: 'text', text: MEMORY_SAVED_EVENT_TEXT }],
      metadata: { visibleInTranscript: true, memorySave: true },
      payload: { memories },
      source: 'roomote',
    },
  });
}

export async function setFastAgentOpenCodeSession({
  sessionId,
  openCodeSessionId,
}: {
  sessionId: string;
  openCodeSessionId: string | null;
}): Promise<void> {
  await fastAgentConversationRepository.setOpenCodeSession({
    conversationId: sessionId,
    openCodeSessionId,
  });
}

/**
 * Tell the user, once, about a setup turn that ended without a reply because
 * its delivery was given up on. The event id derives from the turn, so the
 * queue and the web runner cannot both post it. The caller holds the turn lock.
 */
export async function postFastAgentAbandonedSetupTurnNotice({
  sessionId,
  turnId,
}: {
  sessionId: string;
  turnId: string;
}): Promise<void> {
  const text =
    'I could not finish this part of setup after several attempts. You can try again, or reply here to continue.';
  const { inserted } = await upsertFastAgentMessage({
    sessionId,
    insertOnly: true,
    message: {
      eventId: `${turnId}:abandoned`,
      turnId,
      turnSeq: 2_000_000_000,
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      contentBlocks: [{ type: 'text', text }],
      metadata: {
        visibleInTranscript: true,
        purpose: 'closeout',
        setupTurnFailed: true,
      },
      payload: { purpose: 'closeout' },
      source: 'web',
    },
  });
  if (!inserted) return;

  // OpenCode's own transcript lacks this notice. Record it in the history the
  // model context is rebuilt from, and forget the native session so the next
  // turn rebuilds from that history. Only the failure is recorded: like any
  // platform turn's input, an answer the user submitted is not in that history,
  // so after a retry the model may have to ask for it again.
  try {
    await appendFastAgentVisibleMessages({
      sessionId,
      messages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
    });
  } catch (error) {
    // The notice is already visible and a later call would not get this far.
    console.error(
      `[Fast Agent] Failed to mirror abandoned setup turn notice ${turnId}: ${formatErrorForLog(error)}`,
    );
  }
  await setFastAgentOpenCodeSession({ sessionId, openCodeSessionId: null });
}
