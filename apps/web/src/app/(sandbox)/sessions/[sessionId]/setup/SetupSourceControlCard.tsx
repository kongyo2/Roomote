'use client';

import { useCallback, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  SetupSourceControlStatus,
  SourceControlProvider,
} from '@roomote/types';

import { useTRPC } from '@/trpc/client';
import { buildSetupSessionSourceControlReturnTarget } from '@/lib/server/source-control-oauth-redirect';
import {
  ArrowRight,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  GitBranch,
} from '@/components/system';

import {
  SetupSessionActionCard,
  SetupSessionActionCardActions,
  type SetupCardPresentation,
} from './SetupSessionActionCard';
import { SourceControlConfiguration } from './SourceControlConfiguration';
import { SourceControlConnection } from './SourceControlConnection';
import { SourceControlProviderPicker } from './SourceControlProviderPicker';
import {
  getInitialSourceControlCardStage,
  type SourceControlCardStage,
} from './source-control-card-stage';

type SetupSourceControlCardReturn =
  | {
      sessionId: string;
      buildReturnPath?: (provider: SourceControlProvider) => string;
    }
  | {
      sessionId?: undefined;
      buildReturnPath: (provider: SourceControlProvider) => string;
    };

function removeSourceControlSyncMarker() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('sync')) return;

  url.searchParams.delete('sync');
  window.history.replaceState(
    null,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
}

/**
 * Trusted source-control action for first-run setup. Provider authorization
 * returns to the setup session unless the caller supplies its own return path.
 *
 * Provider configuration remains trusted UI, but detailed provider-specific
 * instructions and credentials live in a dialog so they do not overwhelm the
 * card.
 */
export function SetupSessionSourceControlCardBody({
  sourceControlSetup,
  explicitlySelectedProvider,
  sessionId,
  buildReturnPath,
  preferredProvider,
  onDismiss,
  presentation = 'conversation',
}: {
  sourceControlSetup: SetupSourceControlStatus;
  explicitlySelectedProvider: SourceControlProvider | null;
  preferredProvider?: SourceControlProvider;
  onDismiss?: () => void;
  presentation?: SetupCardPresentation;
} & SetupSourceControlCardReturn) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [stage, setStage] = useState<SourceControlCardStage>(() =>
    getInitialSourceControlCardStage(
      sourceControlSetup,
      preferredProvider ?? explicitlySelectedProvider,
      searchParams,
    ),
  );
  const [configOpen, setConfigOpen] = useState(false);
  const [activeProvider, setActiveProvider] =
    useState<SourceControlProvider | null>(null);
  // The GitHub dialog can only create an app, so an app that is already
  // configured needs its own way to the connect stage.
  const githubAppConfigured = sourceControlSetup.providers.some(
    (candidate) =>
      candidate.provider === 'github' && candidate.configStepSatisfied,
  );
  const saveSourceControlProviderChoice = useMutation(
    trpc.setupNew.saveSourceControlProviderChoice.mutationOptions({
      onSuccess: async (_result, variables) => {
        setActiveProvider(variables.provider);
        await queryClient.invalidateQueries({
          queryKey: trpc.setupNew.status.queryKey(),
        });
        setStage('config');
        setConfigOpen(
          !(variables.provider === 'github' && githubAppConfigured),
        );
      },
      onError: (error) => toast.error(error.message),
    }),
  );
  const skipSourceControl = useMutation(
    trpc.setup.skipSourceControl.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: trpc.setupNew.status.queryKey(),
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );
  const refreshSetupStatus = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: trpc.setupNew.status.queryKey(),
    });
  }, [queryClient, trpc]);

  const provider =
    activeProvider ??
    preferredProvider ??
    explicitlySelectedProvider ??
    // A capability offer that names no provider passes neither of the above.
    sourceControlSetup.selectedProvider ??
    sourceControlSetup.runtimeConfiguredProvider ??
    sourceControlSetup.preselectedProvider;
  const canUseConfiguredApp = provider === 'github' && githubAppConfigured;
  // Process environment values take precedence over saved ones, so a newly
  // created app would not replace an app that uses any of them.
  const configuredAppUsesRuntimeEnv =
    canUseConfiguredApp &&
    sourceControlSetup.providers.some(
      (candidate) =>
        candidate.provider === 'github' &&
        candidate.fields.some((field) => field.runtimeSatisfied),
    );
  const providerLabel =
    sourceControlSetup.providers.find(
      (candidate) => candidate.provider === provider,
    )?.label ?? provider;
  const returnPath =
    sessionId === undefined
      ? buildReturnPath(provider)
      : (buildReturnPath?.(provider) ??
        buildSetupSessionSourceControlReturnTarget({ sessionId, provider }));
  const dismiss =
    onDismiss ??
    (sessionId === undefined
      ? null
      : () => skipSourceControl.mutate({ sessionId }));
  const oauthError =
    searchParams.get(provider) === 'error'
      ? searchParams.get('reason') || `${provider} authorization was cancelled.`
      : null;

  const cardTitle =
    stage === 'provider'
      ? 'Connect source control'
      : stage === 'config'
        ? `Set up ${providerLabel}`
        : `Authorize ${providerLabel}`;
  const configuredAppIntro = configuredAppUsesRuntimeEnv
    ? "A GitHub App is already configured in the deployment's environment variables. Use it, or change those variables to use another app."
    : 'A GitHub App is already configured. Use it, or configure GitHub again to replace it.';
  const conversationIntro =
    stage === 'provider'
      ? 'Connect the service that hosts your repositories so I can work on your code.'
      : stage === 'config'
        ? canUseConfiguredApp
          ? configuredAppIntro
          : `Add the ${providerLabel} app credentials. The detailed setup opens in a separate dialog.`
        : `Give me access to ${providerLabel} and sync the repositories I can work with.`;
  const checklistIntro =
    stage === 'provider'
      ? 'Connect the service that hosts your repositories.'
      : stage === 'config'
        ? canUseConfiguredApp
          ? configuredAppIntro
          : `Add the ${providerLabel} app credentials.`
        : `Authorize ${providerLabel} and choose which repositories Roomote can use.`;

  const configureActions = (
    <>
      {canUseConfiguredApp ? (
        <Button
          type="button"
          onClick={() => {
            setActiveProvider('github');
            setStage('connect');
          }}
        >
          Use the configured GitHub App
          <ArrowRight />
        </Button>
      ) : null}
      {configuredAppUsesRuntimeEnv ? null : (
        <Button
          type="button"
          variant={canUseConfiguredApp ? 'outline' : 'default'}
          onClick={() => setConfigOpen(true)}
        >
          Configure {providerLabel}
          {canUseConfiguredApp ? null : <ArrowRight />}
        </Button>
      )}
    </>
  );

  return (
    <SetupSessionActionCard
      title={cardTitle}
      icon={<GitBranch />}
      intro={presentation === 'checklist' ? checklistIntro : conversationIntro}
      presentation={presentation}
    >
      {oauthError ? (
        <p className="callout-destructive rounded-lg px-3 py-2 text-sm text-destructive">
          {oauthError}
        </p>
      ) : null}
      {stage === 'provider' ? (
        <SourceControlProviderPicker
          sourceControlSetup={sourceControlSetup}
          onContinue={(nextProvider) =>
            saveSourceControlProviderChoice.mutate({ provider: nextProvider })
          }
          disabled={saveSourceControlProviderChoice.isPending}
        />
      ) : stage === 'config' ? (
        <>
          {presentation === 'checklist' ? (
            // The checklist stays open, so another provider can be chosen.
            <SetupSessionActionCardActions onBack={() => setStage('provider')}>
              {configureActions}
            </SetupSessionActionCardActions>
          ) : (
            <SetupSessionActionCardActions>
              {configureActions}
            </SetupSessionActionCardActions>
          )}
          <Dialog open={configOpen} onOpenChange={setConfigOpen}>
            <DialogContent size="2xl">
              <DialogHeader>
                <DialogTitle>Configure {providerLabel}</DialogTitle>
                <DialogDescription>
                  Follow the provider-specific steps, then save the credentials
                  to continue connecting your repositories.
                </DialogDescription>
              </DialogHeader>
              <SourceControlConfiguration
                sourceControlSetup={sourceControlSetup}
                selectedProviderId={provider}
                onContinue={() => {
                  setConfigOpen(false);
                  setStage('connect');
                }}
                returnPath={returnPath}
              />
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <SourceControlConnection
          // A capability offer can name a provider other than the saved choice.
          sourceControlSetup={{
            ...sourceControlSetup,
            selectedProvider: provider,
          }}
          onContinue={refreshSetupStatus}
          onRemoveSyncMarker={removeSourceControlSyncMarker}
          onBack={() => setStage('config')}
          returnPath={returnPath}
        />
      )}
      {dismiss ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            saveSourceControlProviderChoice.isPending ||
            skipSourceControl.isPending
          }
          onClick={() => dismiss()}
        >
          Not now
        </Button>
      ) : null}
    </SetupSessionActionCard>
  );
}

export function SetupSessionSourceControlCard({
  sessionId,
}: {
  sessionId: string;
}) {
  const trpc = useTRPC();
  const statusQuery = useQuery(
    trpc.setupNew.status.queryOptions(undefined, { staleTime: 10_000 }),
  );
  const sourceControlSetup = statusQuery.data?.sourceControlSetup ?? null;
  const explicitlySelectedProvider =
    statusQuery.data?.setupNewState.sourceControlProvider ?? null;
  const hasSynchronizedRepository = sourceControlSetup?.providers.some(
    (provider) => provider.connected && (provider.repositoryCount ?? 0) > 0,
  );
  const sourceControlSkipped = Boolean(
    statusQuery.data?.setupNewState.setupSession?.sourceControlSkippedAt,
  );

  if (
    !sourceControlSetup ||
    hasSynchronizedRepository ||
    sourceControlSkipped
  ) {
    return null;
  }

  return (
    <SetupSessionSourceControlCardBody
      sourceControlSetup={sourceControlSetup}
      explicitlySelectedProvider={explicitlySelectedProvider}
      sessionId={sessionId}
    />
  );
}
