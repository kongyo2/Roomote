import { and, desc, eq, gt, lt, lte, sql } from 'drizzle-orm';

import {
  ACP_ENVELOPE_EVENT_TYPES,
  MODEL_FALLBACK_NOTICE_PAYLOAD_KEY,
  PROVIDER_RETRY_NOTICE_PAYLOAD_KEY,
  SUBAGENT_MODELS_FAILED_PAYLOAD_KEY,
  TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY,
  asRecord,
  extractAcpMessageText,
  toIntegrationToolUserRequest,
  type TaskMessageContentBlock,
} from '@roomote/types';

import { db } from '../db';
import {
  findSessionPromptSenders,
  findTaskPromptSenders,
} from './integration-tool-auto-owner';
import {
  fastAgentMessages,
  sessions,
  sessionTasks,
  taskMessages,
  tasks,
} from '../schema';

const REQUEST_HISTORY_LIMIT = 20;
const REPLIED_TO_MESSAGE_LIMIT = 3;
const RECENT_TOOL_RESULT_LIMIT = 30;
const RECENT_TOOL_RESULT_OUTPUT_LENGTH = 8_000;
const RECENT_TOOL_RESULT_ARGUMENTS_LENGTH = 2_000;
const READ_CONTENT_RESULT_LIMIT = 40;
const READ_CONTENT_RESULT_OUTPUT_LENGTH = 20_000;
const DELEGATION_PROMPT_LENGTH = 6_000;
const ROOMOTE_SERVER_NAME = 'roomote';

export type TaskIntegrationToolAutoContext = {
  userRequest?: string;
  recentUserMessages: string[];
  agentMessageRepliedTo?: string;
  recentToolResults: Array<{
    tool: string;
    arguments?: unknown;
    output: string;
  }>;
  readContent?: string;
  requestsWrittenBy?: string;
};

type Request = {
  ts: number;
  text: string;
  from: 'session' | 'task' | 'launch';
  eventId?: string;
  userId?: string;
};

function textOf(
  contentBlocks: TaskMessageContentBlock[],
  payload?: unknown,
): string {
  return (
    extractAcpMessageText(contentBlocks, asRecord(payload) ?? null) ?? ''
  ).trim();
}

async function listSessionHumanPrompts(
  conversationId: string,
): Promise<Request[]> {
  const rows = await db
    .select({
      ts: fastAgentMessages.ts,
      eventId: fastAgentMessages.eventId,
      contentBlocks: fastAgentMessages.contentBlocks,
    })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, conversationId),
        eq(fastAgentMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.UserPrompt),
        eq(fastAgentMessages.role, 'user'),
        sql`${fastAgentMessages.metadata}->>'turnSource' = 'human'`,
        sql`coalesce(${fastAgentMessages.metadata}->>'inputKind', 'message') <> 'reaction'`,
        sql`coalesce(${fastAgentMessages.metadata}->>'visibleInTranscript', 'true') <> 'false'`,
      ),
    )
    .orderBy(desc(fastAgentMessages.ts), desc(fastAgentMessages.turnSeq))
    .limit(REQUEST_HISTORY_LIMIT);
  return rows.flatMap((row) => {
    const text = textOf(row.contentBlocks);
    return text
      ? [{ ts: row.ts, text, from: 'session' as const, eventId: row.eventId }]
      : [];
  });
}

async function listTaskHumanPrompts(taskId: string): Promise<Request[]> {
  const rows = await db
    .select({
      ts: taskMessages.ts,
      contentBlocks: taskMessages.contentBlocks,
      payload: taskMessages.payload,
    })
    .from(taskMessages)
    .where(
      and(
        eq(taskMessages.taskId, taskId),
        eq(taskMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.UserPrompt),
        sql`coalesce(${taskMessages.metadata}->>'visibleInTranscript', 'true') <> 'false'`,
        sql`${taskMessages.metadata}->>'userId' is not null`,
      ),
    )
    .orderBy(desc(taskMessages.ts), desc(taskMessages.createdAt))
    .limit(REQUEST_HISTORY_LIMIT);
  return rows.flatMap((row) => {
    const text = toIntegrationToolUserRequest(
      textOf(row.contentBlocks, row.payload),
    );
    return text ? [{ ts: row.ts, text, from: 'task' as const }] : [];
  });
}

async function findSessionReplies(input: {
  conversationId: string;
  afterTs: number;
  untilTs: number;
}): Promise<string | undefined> {
  const rows = await db
    .select({ contentBlocks: fastAgentMessages.contentBlocks })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, input.conversationId),
        gt(fastAgentMessages.ts, input.afterTs),
        lte(fastAgentMessages.ts, input.untilTs),
        eq(
          fastAgentMessages.eventType,
          ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
        ),
        eq(fastAgentMessages.role, 'assistant'),
        sql`coalesce(${fastAgentMessages.metadata}->>'visibleInTranscript', 'true') <> 'false'`,
        sql`coalesce(${fastAgentMessages.metadata}->>'inferenceRetryNotice', 'false') <> 'true'`,
        sql`not (${fastAgentMessages.payload} ? ${MODEL_FALLBACK_NOTICE_PAYLOAD_KEY})`,
      ),
    )
    .orderBy(desc(fastAgentMessages.ts), desc(fastAgentMessages.turnSeq))
    .limit(REPLIED_TO_MESSAGE_LIMIT);
  const text = rows
    .reverse()
    .map((row) => textOf(row.contentBlocks))
    .filter(Boolean)
    .join('\n\n');
  return text || undefined;
}

async function findTaskReplies(input: {
  taskId: string;
  afterTs: number;
  beforeTs: number;
}): Promise<string | undefined> {
  const payload = taskMessages.payload;
  const rows = await db
    .select({
      contentBlocks: taskMessages.contentBlocks,
      payload: taskMessages.payload,
    })
    .from(taskMessages)
    .where(
      and(
        eq(taskMessages.taskId, input.taskId),
        gt(taskMessages.ts, input.afterTs),
        lt(taskMessages.ts, input.beforeTs),
        eq(taskMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.AssistantMessage),
        sql`coalesce(${taskMessages.metadata}->>'visibleInTranscript', 'true') <> 'false'`,
        sql`not (${payload} ? ${PROVIDER_RETRY_NOTICE_PAYLOAD_KEY})`,
        sql`not (${payload} ? ${TERMINAL_PROVIDER_ERROR_PAYLOAD_KEY})`,
        sql`not (${payload} ? ${SUBAGENT_MODELS_FAILED_PAYLOAD_KEY})`,
        sql`not (${payload} ? ${MODEL_FALLBACK_NOTICE_PAYLOAD_KEY})`,
      ),
    )
    .orderBy(desc(taskMessages.ts), desc(taskMessages.createdAt))
    .limit(REPLIED_TO_MESSAGE_LIMIT);
  const text = rows
    .reverse()
    .map((row) => textOf(row.contentBlocks, row.payload))
    .filter(Boolean)
    .join('\n\n');
  return text || undefined;
}

async function findRecentTaskToolResults(
  taskId: string,
): Promise<TaskIntegrationToolAutoContext['recentToolResults']> {
  const payload = taskMessages.payload;
  const rows = await db
    .select({
      toolName: sql<
        string | null
      >`coalesce(${payload}->>'mcpToolName', ${payload}->>'toolName')`,
      serverName: sql<
        string | null
      >`coalesce(${payload}->>'mcpServerName', ${payload}->>'serverName')`,
      arguments: sql<unknown>`case when length((${payload}->'rawInput')::text) <= ${RECENT_TOOL_RESULT_ARGUMENTS_LENGTH} then ${payload}->'rawInput' end`,
      output: sql<
        string | null
      >`left(${payload}->>'output', ${RECENT_TOOL_RESULT_OUTPUT_LENGTH})`,
    })
    .from(taskMessages)
    .where(
      and(
        eq(taskMessages.taskId, taskId),
        eq(taskMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.ToolResult),
        sql`${payload}->>'status' = 'completed'`,
        sql`${payload}->>'isMcp' = 'true'`,
        sql`coalesce(${payload}->>'mcpServerName', '') <> ${ROOMOTE_SERVER_NAME}`,
      ),
    )
    .orderBy(desc(taskMessages.ts), desc(taskMessages.createdAt))
    .limit(RECENT_TOOL_RESULT_LIMIT);
  return rows.reverse().flatMap((row) => {
    if (!row.toolName || !row.output?.trim()) return [];
    return [
      {
        tool: row.serverName
          ? `${row.serverName}.${row.toolName}`
          : row.toolName,
        ...(row.arguments === null || row.arguments === undefined
          ? {}
          : { arguments: row.arguments }),
        output: row.output,
      },
    ];
  });
}

async function findTaskReadContent(
  taskId: string,
  sinceTs: number,
): Promise<string | undefined> {
  const payload = taskMessages.payload;
  const rows = await db
    .select({
      output: sql<
        string | null
      >`left(${payload}->>'output', ${READ_CONTENT_RESULT_OUTPUT_LENGTH})`,
    })
    .from(taskMessages)
    .where(
      and(
        eq(taskMessages.taskId, taskId),
        gt(taskMessages.ts, sinceTs),
        eq(taskMessages.eventType, ACP_ENVELOPE_EVENT_TYPES.ToolResult),
        sql`${payload}->>'status' = 'completed'`,
      ),
    )
    .orderBy(desc(taskMessages.ts), desc(taskMessages.createdAt))
    .limit(READ_CONTENT_RESULT_LIMIT);
  const text = rows
    .reverse()
    .map((row) => row.output?.trim() ?? '')
    .filter(Boolean)
    .join('\n\n');
  return text || undefined;
}

export async function isSessionDelegatedTask(
  sessionId: string,
  taskId: string,
): Promise<boolean> {
  const [association] = await db
    .select({ taskId: sessionTasks.taskId })
    .from(sessionTasks)
    .where(
      and(
        eq(sessionTasks.sessionId, sessionId),
        eq(sessionTasks.taskId, taskId),
        eq(sessionTasks.origin, 'fast_delegation'),
      ),
    )
    .limit(1);
  return association !== undefined;
}

export async function resolveTaskIntegrationToolAutoContext(input: {
  taskId: string;
  sessionId: string;
}): Promise<TaskIntegrationToolAutoContext> {
  const [link] = await db
    .select({
      origin: sessionTasks.origin,
      fastConversationId: sessions.fastConversationId,
      prompt: tasks.prompt,
      createdAt: tasks.createdAt,
      initiatorUserId: tasks.initiatorUserId,
    })
    .from(sessionTasks)
    .innerJoin(sessions, eq(sessions.id, sessionTasks.sessionId))
    .innerJoin(tasks, eq(tasks.id, sessionTasks.taskId))
    .where(
      and(
        eq(sessionTasks.taskId, input.taskId),
        eq(sessionTasks.sessionId, input.sessionId),
      ),
    )
    .limit(1);
  const conversationId = link?.fastConversationId ?? null;
  const delegated = link?.origin === 'fast_delegation';
  const launchPrompt = toIntegrationToolUserRequest(link?.prompt);

  const [sessionPrompts, taskPrompts, taskToolResults] = await Promise.all([
    conversationId ? listSessionHumanPrompts(conversationId) : [],
    listTaskHumanPrompts(input.taskId),
    findRecentTaskToolResults(input.taskId),
  ]);
  const readContent = await findTaskReadContent(
    input.taskId,
    taskPrompts[0]?.ts ?? 0,
  );

  const requests: Request[] = [
    ...sessionPrompts,
    ...taskPrompts,
    ...(launchPrompt && link && !delegated
      ? [
          {
            ts: link.createdAt.getTime(),
            text: launchPrompt,
            from: 'launch' as const,
            ...(link.initiatorUserId ? { userId: link.initiatorUserId } : {}),
          },
        ]
      : []),
  ].sort((left, right) => left.ts - right.ts);
  const latest = requests.at(-1);

  let agentMessageRepliedTo: string | undefined;
  if (latest?.from === 'session' && conversationId) {
    const previous = sessionPrompts.find(
      (prompt) => prompt.eventId !== latest.eventId && prompt.ts < latest.ts,
    );
    agentMessageRepliedTo = await findSessionReplies({
      conversationId,
      afterTs: previous?.ts ?? 0,
      untilTs: latest.ts,
    });
  } else if (latest?.from === 'task') {
    const previous = taskPrompts.find((prompt) => prompt.ts < latest.ts);
    agentMessageRepliedTo = await findTaskReplies({
      taskId: input.taskId,
      afterTs: previous?.ts ?? 0,
      beforeTs: latest.ts,
    });
  }

  const [sessionSenders, taskSenders] = await Promise.all([
    conversationId && sessionPrompts.length > 0
      ? findSessionPromptSenders(conversationId)
      : undefined,
    taskPrompts.length > 0 ? findTaskPromptSenders(input.taskId) : undefined,
  ]);
  const authors = [
    ...[sessionSenders, taskSenders].flatMap((senders) =>
      senders ? [senders.kind === 'one' ? senders.userId : undefined] : [],
    ),
    ...requests
      .filter((request) => request.from === 'launch')
      .map((request) => request.userId),
  ];
  const [author] = authors;
  const requestsWrittenBy =
    author && authors.every((other) => other === author) ? author : undefined;

  return {
    ...(latest ? { userRequest: latest.text } : {}),
    recentUserMessages: requests.map((request) => request.text),
    ...(requestsWrittenBy ? { requestsWrittenBy } : {}),
    ...(agentMessageRepliedTo ? { agentMessageRepliedTo } : {}),
    recentToolResults: [
      ...(delegated && launchPrompt
        ? [
            {
              tool: `${ROOMOTE_SERVER_NAME}.launch_task`,
              output: `The session's agent launched this task with these instructions:\n${launchPrompt.slice(0, DELEGATION_PROMPT_LENGTH)}`,
            },
          ]
        : []),
      ...taskToolResults,
    ],
    ...(readContent ? { readContent } : {}),
  };
}
