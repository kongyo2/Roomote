'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { useTRPC } from '@/trpc/client';

/**
 * Chooses guided setup and opens its session. Callers show the pending and
 * error states.
 */
export function useStartGuidedSetup() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();

  return useMutation(
    trpc.setup.startGuided.mutationOptions({
      onSuccess: async ({ sessionId }) => {
        const queryKey = trpc.setup.sessionStatus.queryKey();
        // The session layout routes by this cached status. One from before
        // the choice, or still on its way, would send the administrator back
        // to /setup.
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData(
          queryKey,
          (previous) =>
            previous && {
              ...previous,
              mode: 'guided' as const,
              sessionId,
              ready: true,
              completed: false,
            },
        );
        router.replace(`/sessions/${sessionId}`);
        // The session can be another administrator's, who alone continues it.
        void queryClient.invalidateQueries({ queryKey });
      },
      onError: () => {
        // Setup may have been completed, or the provider removed, elsewhere.
        for (const queryKey of [
          trpc.setup.sessionStatus.queryKey(),
          trpc.setupNew.status.queryKey(),
        ]) {
          void queryClient.invalidateQueries({ queryKey });
        }
      },
    }),
  );
}
