import {
  claimPendingOutOfBandTaskMessages,
  releaseClaimedOutOfBandTaskMessages,
} from '@roomote/db/server';
import {
  wrapCommunicationMessage,
  wrapOutOfBandContext,
  type CommunicationProvider,
  type QueuedCommunicationMessage,
} from '@roomote/types';

type ClaimedCommunicationOutOfBandContext = {
  messageIds: string[];
};

export async function attachOutOfBandContextToCommunicationMessage(input: {
  taskId: string;
  provider: Exclude<CommunicationProvider, 'slack'>;
  message: QueuedCommunicationMessage;
}): Promise<{
  message: QueuedCommunicationMessage;
  claim: ClaimedCommunicationOutOfBandContext | null;
}> {
  let claimed;
  try {
    claimed = await claimPendingOutOfBandTaskMessages(input.taskId);
  } catch (error) {
    console.warn(
      `[communicationOutOfBand] Failed to claim out-of-band messages for task ${input.taskId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { message: input.message, claim: null };
  }

  const contextBlock = wrapOutOfBandContext(
    claimed.map((message) => ({ sentAtMs: message.ts, text: message.text })),
  );

  if (!contextBlock) {
    if (claimed.length > 0) {
      await releaseCommunicationOutOfBandClaim({
        messageIds: claimed.map((message) => message.id),
      });
    }
    return { message: input.message, claim: null };
  }

  const currentMessageBlock =
    input.message.formattedPrompt ??
    wrapCommunicationMessage(input.provider, input.message);

  return {
    message: {
      ...input.message,
      formattedPrompt: `${contextBlock}\n\n${currentMessageBlock}`,
    },
    claim: { messageIds: claimed.map((message) => message.id) },
  };
}

export async function releaseCommunicationOutOfBandClaim(
  claim: ClaimedCommunicationOutOfBandContext | null,
): Promise<void> {
  if (!claim || claim.messageIds.length === 0) {
    return;
  }

  try {
    await releaseClaimedOutOfBandTaskMessages(claim.messageIds);
  } catch (error) {
    console.warn(
      `[communicationOutOfBand] Failed to release claimed out-of-band messages: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
