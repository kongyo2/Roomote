'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { useTRPC } from '@/trpc/client';

export function useStartGuidedSetup() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();

  return useMutation(
    trpc.setup.startGuided.mutationOptions({
      onSuccess: async ({ sessionId }) => {
        const queryKey = trpc.setup.sessionStatus.queryKey();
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
        void queryClient.invalidateQueries({ queryKey });
      },
      onError: () => {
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
