import type { LinearClient } from './linear-client';
import type { AgentSession, LinearComment } from './types';

export async function enrichSessionComments(
  linearClient: LinearClient,
  agentSession: AgentSession,
): Promise<AgentSession> {
  const issueId = agentSession.issue.id;
  const triggeringCommentId = agentSession.comment?.id;

  try {
    const result = await linearClient.getIssueComments(issueId);

    if (!result.success || !result.comments) {
      console.warn(
        `[enrichSessionComments] Failed to fetch comments for issue ${issueId}: ${result.error ?? 'unknown error'}, using webhook previousComments as fallback`,
      );
      return agentSession;
    }

    const enrichedComments: LinearComment[] = result.comments.filter(
      (c) => c.id !== triggeringCommentId,
    );

    const webhookCount = agentSession.previousComments?.length ?? 0;
    const apiCount = enrichedComments.length;

    if (apiCount > webhookCount) {
      console.log(
        `[enrichSessionComments] Enriched comments for issue ${issueId}: ` +
          `webhook had ${webhookCount}, API returned ${apiCount} ` +
          `(${apiCount - webhookCount} additional comments found)`,
      );
    } else {
      console.log(
        `[enrichSessionComments] Comments for issue ${issueId}: ` +
          `webhook had ${webhookCount}, API returned ${apiCount}`,
      );
    }

    return {
      ...agentSession,
      previousComments: enrichedComments,
    };
  } catch (error) {
    console.error(
      `[enrichSessionComments] Unexpected error enriching comments for issue ${issueId}: ` +
        `${error instanceof Error ? error.message : String(error)}, using webhook previousComments as fallback`,
    );
    return agentSession;
  }
}
