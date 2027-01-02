import {
  type ClaimedOutOfBandTaskMessage,
  claimPendingOutOfBandTaskMessages,
  releaseClaimedOutOfBandTaskMessages,
} from '@roomote/db/server';
import { wrapOutOfBandContext } from '@roomote/types';

export interface ClaimedOutOfBandContext {
  contextBlock: string;
  messageIds: string[];
}

export async function claimOutOfBandContextForPrompt(
  taskId: string,
): Promise<ClaimedOutOfBandContext | null> {
  let claimed: ClaimedOutOfBandTaskMessage[];

  try {
    claimed = await claimPendingOutOfBandTaskMessages(taskId);
  } catch (error) {
    console.warn(
      `[outOfBandContext] Failed to claim out-of-band messages for task ${taskId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return null;
  }

  const contextBlock = wrapOutOfBandContext(
    claimed.map((message) => ({ sentAtMs: message.ts, text: message.text })),
  );

  if (!contextBlock) {
    if (claimed.length > 0) {
      await releaseOutOfBandContext({
        contextBlock: '',
        messageIds: claimed.map((message) => message.id),
      });
    }

    return null;
  }

  return {
    contextBlock,
    messageIds: claimed.map((message) => message.id),
  };
}

export async function releaseOutOfBandContext(
  context: ClaimedOutOfBandContext | null,
): Promise<void> {
  if (!context) {
    return;
  }

  try {
    await releaseClaimedOutOfBandTaskMessages(context.messageIds);
  } catch (error) {
    console.warn(
      `[outOfBandContext] Failed to release claimed out-of-band messages: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export function withOutOfBandContext(
  context: ClaimedOutOfBandContext | null,
  prompt: string,
): string {
  return context ? `${context.contextBlock}\n\n${prompt}` : prompt;
}
