import {
  decideIntegrationToolApproval,
  getIntegrationToolApproval,
} from '@roomote/db/server';
import type { IntegrationToolApprovalDecision } from '@roomote/types';

export async function decideCommunicationToolApproval(
  userId: string | null,
  decision: IntegrationToolApprovalDecision,
): Promise<boolean> {
  if (!userId) return false;
  const row = await getIntegrationToolApproval(decision.approvalId);
  if (!row || row.requesterUserId !== userId) return false;
  try {
    await decideIntegrationToolApproval(
      { sessionId: row.sessionId, userId },
      decision,
    );
    return true;
  } catch {
    return false;
  }
}
