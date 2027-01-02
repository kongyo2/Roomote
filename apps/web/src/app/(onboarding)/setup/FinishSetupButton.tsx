'use client';

import { useState, type ComponentProps } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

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

/**
 * Completes first-run setup with whatever is configured. It asks first when
 * source control or a sandbox is missing, or when that is not known.
 */
export function FinishSetupButton({
  variant,
  size,
}: Pick<ComponentProps<typeof Button>, 'variant' | 'size'>) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const status = useQuery(
    trpc.setupNew.status.queryOptions(undefined, { staleTime: 10_000 }),
  );
  const finishSetup = useMutation(
    trpc.setup.complete.mutationOptions({
      onSuccess: async () => {
        // The layouts route by these queries, so they have to know that setup
        // is complete before Home opens.
        await Promise.all(
          [
            trpc.setup.status.queryKey(),
            trpc.setup.sessionStatus.queryKey(),
            trpc.setupNew.status.queryKey(),
            trpc.onboarding.status.queryKey(),
          ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
        router.replace('/');
        router.refresh();
      },
      onError: (error) => toast.error(error.message),
    }),
  );
  // Stay busy after success, until Home replaces this page.
  const finishing = finishSetup.isPending || finishSetup.isSuccess;

  // Null while the status is loading or could not be loaded.
  const missing = status.isSuccess
    ? [
        ...(status.data.sourceControlSetup.providers.some(
          ({ connected, repositoryCount }) =>
            connected && (repositoryCount ?? 0) > 0,
        )
          ? []
          : ['source control']),
        ...(status.data.computeSetup.setupSatisfied ? [] : ['a sandbox']),
      ]
    : null;

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        loading={finishing}
        onClick={() => {
          if (missing?.length === 0) finishSetup.mutate(undefined);
          else setConfirming(true);
        }}
      >
        Finish setup
      </Button>

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!finishing) setConfirming(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Finish setup?</DialogTitle>
            <DialogDescription>
              {missing?.length
                ? `Not set up yet: ${missing.join(' and ')}. `
                : null}
              You can add what is missing later in Settings.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={finishing}
              onClick={() => setConfirming(false)}
            >
              Keep setting up
            </Button>
            <Button
              type="button"
              loading={finishing}
              onClick={() => finishSetup.mutate(undefined)}
            >
              Finish setup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
