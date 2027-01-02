'use client';

import { useQuery } from '@tanstack/react-query';
import type { ServiceCredentialApprovals } from '@roomote/types';

function sessionIntegrationApprovalsQueryKey(sessionId: string) {
  return ['session-integration-approvals', sessionId] as const;
}

async function fetchSessionIntegrationApprovals(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ServiceCredentialApprovals> {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/secrets`,
    { cache: 'no-store', credentials: 'same-origin', signal },
  );
  if (!response.ok) throw new Error('Unavailable');
  return (await response.json()) as ServiceCredentialApprovals;
}

export function useSessionIntegrationApprovals(sessionId: string | undefined) {
  return useQuery({
    queryKey: sessionIntegrationApprovalsQueryKey(sessionId ?? ''),
    enabled: Boolean(sessionId),
    queryFn: ({ signal }) =>
      fetchSessionIntegrationApprovals(sessionId ?? '', signal),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}
