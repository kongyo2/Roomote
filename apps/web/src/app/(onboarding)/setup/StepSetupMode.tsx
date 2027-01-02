'use client';

import type { SetupModelProviderId, SetupModelStatus } from '@roomote/types';

import {
  ArrowRight,
  Button,
  MessagesSquare,
  Spinner,
} from '@/components/system';
import { cn } from '@/lib/utils';

import { FinishSetupButton } from './FinishSetupButton';
import { SetupFooter } from './SetupFooter';
import { StepTitle } from './StepTitle';
import type { useStartGuidedSetup } from './useStartGuidedSetup';

function getProviderLabel(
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
  // Stay busy after success, until the session replaces this page.
  const starting = startGuided.isPending || startGuided.isSuccess;

  return (
    <div className="relative w-full max-w-2xl space-y-6 py-2 md:py-0">
      <StepTitle text="How do you want to set up Roomote?" />
      <div className="max-w-xl space-y-4">
        <div className="max-w-md space-y-0.5">
          <Button
            type="button"
            className={cn(
              'group flex h-auto w-full items-center gap-3 py-4 text-left whitespace-normal',
              'hover:text-accent-foreground hover:bg-foreground',
            )}
            disabled={starting}
            onClick={() => startGuided.mutate()}
          >
            {starting ? <Spinner /> : <MessagesSquare />}
            <span className="grow space-y-1">
              <span className="block">Guided setup</span>
              <span className="block text-sm font-normal">
                Roomote helps you connect everything in a conversation. It uses{' '}
                {getProviderLabel(modelSetup, savedProvider)} and starts right
                away.
              </span>
            </span>
            <ArrowRight />
          </Button>
        </div>

        {startGuided.isError ? (
          <div role="alert" className="space-y-1 text-sm">
            <p className="font-semibold text-destructive">
              The setup conversation could not be started.
            </p>
            <p className="text-muted-foreground">{startGuided.error.message}</p>
          </div>
        ) : null}

        <SetupFooter>
          <FinishSetupButton variant="outline" />
        </SetupFooter>
      </div>
    </div>
  );
}
