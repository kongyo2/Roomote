'use client';

import { useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import { FinishSetupButton } from '@/app/(onboarding)/setup/FinishSetupButton';
import { useUser } from '@/hooks/useUser';
import { useTRPC } from '@/trpc/client';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/system';

/** Asks first, then leaves the setup session for the manual checklist. */
function ManualSetupButton({
  refreshSetupStatus,
}: {
  refreshSetupStatus: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const chooseManual = useMutation(
    trpc.setup.chooseManual.mutationOptions({
      onSuccess: async () => {
        // The layouts route by the cached status. One from before the choice
        // would send the administrator back to this session.
        await refreshSetupStatus();
        router.push('/setup');
      },
      onError: async (error) => {
        toast.error(error.message);
        // Setup may have been completed elsewhere in the meantime.
        await refreshSetupStatus();
      },
    }),
  );
  // Stay busy after success, until the checklist replaces this page.
  const switching = chooseManual.isPending || chooseManual.isSuccess;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setConfirming(true)}
      >
        Manual setup
      </Button>

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!switching) setConfirming(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch to manual setup?</DialogTitle>
            <DialogDescription>
              Roomote stops its current setup response. The conversation is
              kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={switching}
              onClick={() => setConfirming(false)}
            >
              Stay here
            </Button>
            <Button
              type="button"
              loading={switching}
              onClick={() => chooseManual.mutate()}
            >
              Switch
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const subscribeToNothing = () => () => {};

/**
 * Lets administrators move on from the setup session without a reply from
 * Roomote. Shown only in that session, and only until setup is complete.
 */
export function SetupSessionControls({ sessionId }: { sessionId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { user } = useUser();
  const isAdmin = user?.isAdmin === true;
  // The shell can cache the status before this part of the page hydrates, and
  // the server never has it. The first render must match the server's.
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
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
      // The conversation can complete setup without an action here. Checking
      // never starts a turn, and also completes setup after queued starter work.
      refetchInterval: ({ state }) =>
        state.data?.sessionId === sessionId && !state.data.completed
          ? 10_000
          : false,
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
    !hydrated ||
    !setupIncomplete ||
    !sessionStatus ||
    sessionStatus.completed ||
    sessionStatus.sessionId !== sessionId
  ) {
    return null;
  }

  return (
    // The right padding leaves room for the mobile sidebar toggle.
    <div className="shrink-0 border-b border-border">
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
        <ManualSetupButton refreshSetupStatus={refreshSetupStatus} />
        <FinishSetupButton variant="outline" size="sm" />
      </div>
    </div>
  );
}
