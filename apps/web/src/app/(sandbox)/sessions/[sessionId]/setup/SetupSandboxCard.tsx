'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ComputeProvider } from '@roomote/types';
import { toast } from 'sonner';

import { useTRPC } from '@/trpc/client';
import { Container } from '@/components/system';
import { Button } from '@/components/system';

import { SandboxConfiguration } from './SandboxConfiguration';
import { SandboxProviderPicker } from './SandboxProviderPicker';
import {
  SetupSessionActionCard,
  type SetupCardPresentation,
} from './SetupSessionActionCard';

/**
 * Inline sandbox setup for first-run setup. Runtime/env-var configured
 * providers make the compute status ready and therefore never show this card.
 * Otherwise, this trusted provider/configuration UI appears when the caller
 * forces it, or once the administrator selects coding work that needs to
 * launch.
 */
export function SetupSandboxCard({
  forceVisible = false,
  onDismiss,
  presentation = 'conversation',
}: {
  forceVisible?: boolean;
  onDismiss?: () => void;
  presentation?: SetupCardPresentation;
} = {}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [selectedProvider, setSelectedProvider] =
    useState<ComputeProvider | null>(null);
  // The choice is saved on selection, so going back must outrank it.
  const [choosingProvider, setChoosingProvider] = useState(false);
  const statusQuery = useQuery(
    trpc.setupNew.status.queryOptions(undefined, {
      refetchInterval: 2_000,
      staleTime: 1_000,
    }),
  );
  const saveProviderChoice = useMutation(
    trpc.setupNew.saveComputeProviderChoice.mutationOptions({
      onSuccess: async (_result, variables) => {
        setSelectedProvider(variables.provider);
        setChoosingProvider(false);
        await queryClient.invalidateQueries({
          queryKey: trpc.setupNew.status.queryKey(),
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const computeSetup = statusQuery.data?.computeSetup;
  const computeReady = computeSetup?.setupSatisfied === true;
  const selectedStarterTaskIds =
    statusQuery.data?.setupNewState.setupSession?.starterTaskSelection?.taskIds;
  const hasSynchronizedRepository =
    statusQuery.data?.sourceControlSetup.providers.some(
      (provider) => provider.connected && (provider.repositoryCount ?? 0) > 0,
    );

  if (
    !computeSetup ||
    computeReady ||
    (!forceVisible &&
      (!hasSynchronizedRepository || !selectedStarterTaskIds?.length))
  ) {
    return null;
  }

  const effectiveProvider = choosingProvider
    ? null
    : (selectedProvider ?? computeSetup.selectedProvider ?? null);

  return (
    <SetupSessionActionCard
      title="I need a sandbox to run tasks"
      icon={<Container />}
      intro={
        presentation === 'checklist'
          ? 'Tasks run in isolated sandboxes.'
          : 'Tasks run in isolated VMs called sandboxes, where I can verify my work.'
      }
      presentation={presentation}
    >
      {effectiveProvider ? (
        <SandboxConfiguration
          computeSetup={computeSetup}
          selectedProviderId={effectiveProvider}
          onContinue={() => {
            void queryClient.invalidateQueries({
              queryKey: trpc.setupNew.status.queryKey(),
            });
          }}
          onBack={() => setChoosingProvider(true)}
        />
      ) : (
        <SandboxProviderPicker
          computeSetup={computeSetup}
          onContinue={(provider) => saveProviderChoice.mutate({ provider })}
          disabled={saveProviderChoice.isPending}
          question={
            presentation === 'checklist' ? 'Where should tasks run?' : undefined
          }
        />
      )}
      {onDismiss ? (
        <Button type="button" size="sm" variant="outline" onClick={onDismiss}>
          Not now
        </Button>
      ) : null}
    </SetupSessionActionCard>
  );
}
