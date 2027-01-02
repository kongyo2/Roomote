'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { useTRPC } from '@/trpc/client';

import { useIntegrationToolAutoApprovalsExperiment } from './useIntegrationToolAutoApprovalsExperiment';

export function useNewSessionAutoToolApprovals() {
  const { enabled: experimentEnabled } =
    useIntegrationToolAutoApprovalsExperiment();
  const trpc = useTRPC();
  const state = useQuery(
    trpc.fastSessions.autoToolApprovals.queryOptions(
      {},
      { enabled: experimentEnabled },
    ),
  );
  return {
    shown: experimentEnabled && state.data !== undefined,
    available: state.data?.available === true,
  };
}

export function useSessionAutoToolApprovals(
  sessionId: string,
) {
  const { enabled: experimentEnabled } =
    useIntegrationToolAutoApprovalsExperiment();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const state = useQuery(
    trpc.fastSessions.autoToolApprovals.queryOptions(
      { sessionId },
      {
        enabled: experimentEnabled,
        refetchInterval: (query) =>
          query.state.data?.enabled ? 10_000 : false,
      },
    ),
  );
  const save = useMutation(
    trpc.fastSessions.setAutoToolApprovals.mutationOptions({
      onSuccess: (result) => {
        queryClient.setQueryData(
          trpc.fastSessions.autoToolApprovals.queryKey({ sessionId }),
          result,
        );
      },
      onError: () => toast.error('Failed to update tool approvals.'),
    }),
  );
  return {
    state: experimentEnabled ? state.data : undefined,
    isSaving: save.isPending,
    setEnabled: (enabled: boolean) => save.mutate({ sessionId, enabled }),
  };
}
