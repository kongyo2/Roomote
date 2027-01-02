import { replyToChatThread } from '../mcp/roomote-mcp-server/chat-api-client';
import { getRoomoteConfig } from '../mcp/roomote-mcp-server/config';

export const ACTOR_MISMATCH_SKIP_NOTICE_TEXT =
  'A queued message was skipped because this task is currently acting on ' +
  'behalf of a different user. If that was your message, please send it ' +
  'again to run it as yourself.';

export interface ActorMismatchSkipNoticeInput {
  senderUserId: string;
  serverActorUserId: string | null;
}

export type ActorMismatchSkipNotifier = (
  input: ActorMismatchSkipNoticeInput,
) => Promise<void>;

export function createActorMismatchSkipNotifier({
  runId,
  logger,
}: {
  runId: number;
  logger: {
    warn?: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}): ActorMismatchSkipNotifier {
  const notifiedSenderUserIds = new Set<string>();

  return async ({ senderUserId }) => {
    if (notifiedSenderUserIds.has(senderUserId)) {
      return;
    }

    notifiedSenderUserIds.add(senderUserId);

    const warn = logger.warn ?? logger.error;

    try {
      const config = getRoomoteConfig();

      if (!config) {
        warn(
          `[actorMismatchNotice] Cannot post skip notice for run ${runId}: no cloud token available`,
        );
        return;
      }

      await replyToChatThread(config, {
        text: ACTOR_MISMATCH_SKIP_NOTICE_TEXT,
      });
    } catch (error) {
      warn(
        `[actorMismatchNotice] Failed to post skip notice for run ${runId} (sender ${senderUserId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };
}
