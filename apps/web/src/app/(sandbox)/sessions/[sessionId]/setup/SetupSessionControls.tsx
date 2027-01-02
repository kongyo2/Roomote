'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { FinishSetupButton } from '@/app/(onboarding)/setup/FinishSetupButton';
import { useUser } from '@/hooks/useUser';
import { useTRPC } from '@/trpc/client';
import { Button } from '@/components/system';

/**
 * Lets administrators move on from the setup session without a reply from
 * Roomote. Shown only in that session, and only until setup is complete.
 */
export function SetupSessionControls({ sessionId }: { sessionId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { user } = useUser();
  const isAdmin = user?.isAdmin === true;
  const { data: setupStatus } = useQuery(
    trpc.setup.status.queryOptions(undefined, {
      enabled: isAdmin,
      staleTime: 30_000,
    }),
  );
  const setupIncomplete =
    isAdmin && setupStatus != null && setupStatus.setupCompletedAt == null;
  const { data: sessionStatus } = useQuery(
    trpc.setup.sessionStatus.queryOptions(undefined, {
      enabled: setupIncomplete,
      staleTime: 10_000,
    }),
  );

  const refreshSetupStatus = () =>
    Promise.all(
      [
        trpc.setup.status.queryKey(),
        trpc.setup.sessionStatus.queryKey(),
        trpc.setupNew.status.queryKey(),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  const continueSetup = useMutation(
    trpc.setup.continueGuided.mutationOptions({
      onSuccess: async ({ status }) => {
        if (status === 'already_running') {
          toast.info('Roomote is still working on setup.');
        } else if (status === 'completed') {
          await refreshSetupStatus();
        }
      },
      onError: async (error) => {
        toast.error(error.message);
        // Setup may have been completed or left elsewhere in the meantime.
        await refreshSetupStatus();
      },
    }),
  );

  if (
    !setupIncomplete ||
    !sessionStatus ||
    sessionStatus.completed ||
    sessionStatus.sessionId !== sessionId
  ) {
    return null;
  }

  return (
    // The right padding leaves room for the mobile sidebar toggle.
    <div className="shrink-0 border-b-2 border-card">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2 py-2 pr-12 pl-4 text-sm md:pr-4">
        <span className="sr-only text-muted-foreground sm:not-sr-only sm:flex-1">
          Setup in progress
        </span>
        {sessionStatus.ready ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={continueSetup.isPending}
            onClick={() => continueSetup.mutate()}
          >
            Continue setup
          </Button>
        ) : null}
        <FinishSetupButton variant="outline" size="sm" />
      </div>
    </div>
  );
}
