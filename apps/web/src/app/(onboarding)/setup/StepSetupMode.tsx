'use client';

import type { ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SetupModelProviderId, SetupModelStatus } from '@roomote/types';

import { useTRPC } from '@/trpc/client';
import {
  ArrowRight,
  Button,
  ListChecks,
  MessagesSquare,
  Spinner,
} from '@/components/system';

import { FinishSetupButton } from './FinishSetupButton';
import { SetupFooter } from './SetupFooter';
import { StepTitle } from './StepTitle';
import type { useStartGuidedSetup } from './useStartGuidedSetup';

export function getProviderLabel(
  modelSetup: SetupModelStatus,
  savedProvider: SetupModelProviderId | null,
): string {
  // A model set for the whole deployment overrides the saved one. The saved
  // provider is more precise than the one derived from the saved model: a
  // subscription shares its model ids with the provider's API.
  const providerId =
    modelSetup.runtimeProviderId ??
    savedProvider ??
    modelSetup.persistedProviderId;
  return (
    modelSetup.providers.find(({ id }) => id === providerId)?.label ??
    'your configured provider'
  );
}

export function SetupStartError({
  title,
  error,
}: {
  title: string;
  error: { message: string };
}) {
  return (
    <div role="alert" className="space-y-1 text-sm">
      <p className="font-semibold text-destructive">{title}</p>
      <p className="text-muted-foreground">{error.message}</p>
    </div>
  );
}

function ModeButton({
  icon,
  title,
  description,
  busy,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      className="h-auto w-full gap-4 rounded-xl bg-card p-5 text-left whitespace-normal hover:bg-accent disabled:text-muted-foreground"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-selected text-primary">
        {busy ? <Spinner className="size-5" /> : icon}
      </span>
      <span className="grow space-y-1">
        <span className="block">{title}</span>
        <span className="block text-sm font-normal text-muted-foreground">
          {description}
        </span>
      </span>
      <ArrowRight />
    </Button>
  );
}

/** Asks how to continue setup once inference is usable. */
export function StepSetupMode({
  modelSetup,
  savedProvider,
  startGuided,
}: {
  modelSetup: SetupModelStatus;
  savedProvider: SetupModelProviderId | null;
  startGuided: ReturnType<typeof useStartGuidedSetup>;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const chooseManual = useMutation(
    trpc.setup.chooseManual.mutationOptions({
      onSuccess: () => {
        const queryKey = trpc.setup.sessionStatus.queryKey();
        // The checklist replaces this page once the status says so, even when
        // the refresh fails.
        queryClient.setQueryData(
          queryKey,
          (previous) => previous && { ...previous, mode: 'manual' as const },
        );
        return queryClient.invalidateQueries({ queryKey });
      },
      onError: () => {
        // Setup may have been completed elsewhere.
        void queryClient.invalidateQueries({
          queryKey: trpc.setup.sessionStatus.queryKey(),
        });
      },
    }),
  );
  // Stay busy after success, until the session replaces this page.
  const startingGuided = startGuided.isPending || startGuided.isSuccess;
  const busy = startingGuided || chooseManual.isPending;

  return (
    <div className="relative w-full max-w-2xl space-y-6 py-2 md:py-0">
      <StepTitle text="How do you want to set up Roomote?" />
      <div className="max-w-xl space-y-4">
        <div className="max-w-md space-y-3">
          <ModeButton
            icon={<MessagesSquare className="size-5" />}
            title="Guided setup"
            description={
              <>
                Roomote helps you connect everything in a conversation. It uses{' '}
                {getProviderLabel(modelSetup, savedProvider)} and starts right
                away.
              </>
            }
            busy={startingGuided}
            disabled={busy}
            onClick={() => {
              chooseManual.reset();
              startGuided.mutate();
            }}
          />
          <ModeButton
            icon={<ListChecks className="size-5" />}
            title="Manual setup"
            description="Connect everything yourself from a checklist. Your provider is not used unless you start a task."
            busy={chooseManual.isPending}
            disabled={busy}
            onClick={() => {
              startGuided.reset();
              chooseManual.mutate();
            }}
          />
        </div>

        {startGuided.isError ? (
          <SetupStartError
            title="The setup conversation could not be started."
            error={startGuided.error}
          />
        ) : chooseManual.isError ? (
          <SetupStartError
            title="Manual setup could not be opened."
            error={chooseManual.error}
          />
        ) : null}

        <SetupFooter>
          <FinishSetupButton variant="outline" disabled={busy} />
        </SetupFooter>
      </div>
    </div>
  );
}
