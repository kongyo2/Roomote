import {
  ACP_ENVELOPE_EVENT_TYPES,
  ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
  TASK_KICKOFF_MESSAGE_SOURCE,
  TRANSCRIPT_VISIBILITY_METADATA_KEY,
} from '@roomote/types';

import { db } from '../db';
import { taskMessages } from '../schema';

function providerMessageIdToTaskMessageTs(
  messageId: string | null | undefined,
): number | null {
  if (typeof messageId !== 'string' || !messageId.trim()) {
    return null;
  }

  const parsed = Number.parseFloat(messageId);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  if (parsed >= 1_000_000_000 && parsed < 10_000_000_000) {
    return Math.floor(parsed * 1000);
  }

  if (parsed >= 1_000_000_000_000 && parsed < 10_000_000_000_000) {
    return Math.floor(parsed);
  }

  return null;
}

export async function recordTaskKickoffMessage(input: {
  runId: number;
  taskId: string;
  text: string;
  messageId?: string | null;
}): Promise<void> {
  const text = input.text.trim();
  if (!text || !input.taskId || !Number.isFinite(input.runId)) {
    return;
  }

  const ts = providerMessageIdToTaskMessageTs(input.messageId) ?? Date.now();

  await db
    .insert(taskMessages)
    .values({
      runId: input.runId,
      taskId: input.taskId,
      ts,
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      protocol: ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
      contentBlocks: [{ type: 'text', text }],
      metadata: {
        source: TASK_KICKOFF_MESSAGE_SOURCE,
        [TRANSCRIPT_VISIBILITY_METADATA_KEY]: true,
      },
      payload: {
        text,
        source: TASK_KICKOFF_MESSAGE_SOURCE,
      },
    })
    .onConflictDoUpdate({
      target: [
        taskMessages.taskId,
        taskMessages.protocol,
        taskMessages.ts,
        taskMessages.eventType,
      ],
      set: {
        role: 'assistant',
        contentBlocks: [{ type: 'text', text }],
        metadata: {
          source: TASK_KICKOFF_MESSAGE_SOURCE,
          [TRANSCRIPT_VISIBILITY_METADATA_KEY]: true,
        },
        payload: {
          text,
          source: TASK_KICKOFF_MESSAGE_SOURCE,
        },
      },
    });
}

export async function recordTaskKickoffMessageBestEffort(input: {
  runId: number | null | undefined;
  taskId: string | null | undefined;
  text: string;
  messageId?: string | null;
}): Promise<void> {
  if (
    typeof input.runId !== 'number' ||
    !Number.isFinite(input.runId) ||
    typeof input.taskId !== 'string' ||
    !input.taskId.trim()
  ) {
    return;
  }

  try {
    await recordTaskKickoffMessage({
      runId: input.runId,
      taskId: input.taskId,
      text: input.text,
      messageId: input.messageId,
    });
  } catch (error) {
    console.warn(
      `[recordTaskKickoffMessage] Failed for task ${input.taskId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
