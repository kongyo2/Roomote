'use client';

import { useQuery } from '@tanstack/react-query';

import { PendingIntegrationToolApprovals } from '@/components/sessions/PendingIntegrationToolApprovals';
import { useSessionIntegrationToolApprovals } from '@/hooks/useSessionIntegrationToolApprovals';
import { useTRPC } from '@/trpc/client';

export function PendingToolApprovalsPanel({ taskId }: { taskId: string }) {
  const trpc = useTRPC();
  const { data: parentSession } = useQuery(
    trpc.sessions.forTask.queryOptions({ taskId }),
  );
  const sessionId = parentSession?.sessionId;
  const approvals = useSessionIntegrationToolApprovals(sessionId);
  if (!sessionId) return null;

  return (
    <PendingIntegrationToolApprovals
      sessionId={sessionId}
      pending={(approvals.data?.pending ?? []).filter(
        (approval) => approval.taskId === taskId,
      )}
    />
  );
}
