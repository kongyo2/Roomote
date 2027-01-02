'use client';

import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { SETUP_INTEGRATIONS, type SourceControlProvider } from '@roomote/types';

import { useTRPC } from '@/trpc/client';
import { buildManualSetupSourceControlReturnTarget } from '@/lib/server/source-control-oauth-redirect';
import { McpOAuthResultFeedback } from '@/components/layout/McpOAuthResultFeedback';
import { Button, CircleCheck } from '@/components/system';
import { SetupIntegrationList } from '@/app/(sandbox)/sessions/[sessionId]/setup/SetupIntegrationList';
import { SetupSandboxCard } from '@/app/(sandbox)/sessions/[sessionId]/setup/SetupSandboxCard';
import { SetupSessionSourceControlCardBody } from '@/app/(sandbox)/sessions/[sessionId]/setup/SetupSourceControlCard';

import { FinishSetupButton } from './FinishSetupButton';
import { ManualStarterTasks } from './ManualStarterTasks';
import { getProviderLabel, SetupStartError } from './StepSetupMode';
import { StepTitle } from './StepTitle';
import type { useStartGuidedSetup } from './useStartGuidedSetup';

const SETUP_INTEGRATION_IDS = SETUP_INTEGRATIONS.map(({ id }) => id);

const buildSourceControlReturnPath = (provider: SourceControlProvider) =>
  buildManualSetupSourceControlReturnTarget({ provider });

function hasConnectedRepository(
  providers:
    | readonly { connected: boolean; repositoryCount?: number | null }[]
    | undefined,
): boolean {
  return (
    providers?.some(
      ({ connected, repositoryCount }) =>
        connected && (repositoryCount ?? 0) > 0,
    ) === true
  );
}

/** `done` is null while it is not known. */
function ChecklistRow({
  title,
  done,
  optional = false,
  children,
}: {
  title: string;
  done: boolean | null;
  optional?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();

  return (
    <li aria-labelledby={titleId} className="space-y-3 py-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={titleId} className="font-semibold">
          {title}
        </h3>
        {optional ? (
          <span className="text-sm text-muted-foreground">Optional</span>
        ) : null}
        {done === null ? null : (
          <span className="ml-auto flex items-center gap-1.5 text-sm text-muted-foreground">
            {done ? (
              <CircleCheck className="size-4 shrink-0 text-success" />
            ) : null}
            {done ? 'Done' : 'Not set up'}
          </span>
        )}
      </div>
      {children}
    </li>
  );
}

/** Lets an administrator connect everything without a setup conversation. */
export function ManualSetupChecklist({
  startGuided,
}: {
  startGuided: ReturnType<typeof useStartGuidedSetup>;
}) {
  const trpc = useTRPC();
  const { data: status } = useQuery(
    trpc.setupNew.status.queryOptions(undefined, {
      staleTime: 5_000,
      // Access can be approved on the provider's side while this page is open.
      refetchInterval: (query) =>
        hasConnectedRepository(query.state.data?.sourceControlSetup.providers)
          ? false
          : 5_000,
    }),
  );
  const { data: integrations } = useQuery(
    trpc.mcpConnections.effectiveIntegrations.queryOptions(),
  );
  const { data: startedStarterTasks } = useQuery(
    trpc.setup.startedStarterTasks.queryOptions(),
  );
  if (!status) return null;

  const repositoryConnected = hasConnectedRepository(
    status.sourceControlSetup.providers,
  );
  const sandboxReady = status.computeSetup.setupSatisfied;
  const integrationsUnavailable = integrations?.some(
    (integration) => integration.status === 'unavailable',
  );
  const connectedIntegrationIds = new Set<string>(
    integrations
      ?.filter((integration) => integration.status === 'connected')
      .map((integration) => integration.id),
  );
  // Stay busy after success, until the session replaces this page.
  const starting = startGuided.isPending || startGuided.isSuccess;

  return (
    <div className="relative w-full max-w-2xl space-y-6 py-2 md:py-0">
      <McpOAuthResultFeedback />
      <div className="space-y-2">
        <StepTitle text="Set up Roomote" />
        <p>
          Connect what you need, in any order. Select Finish setup when you are
          done; setup stays open until then.
        </p>
      </div>

      <ul className="divide-y divide-foreground/15 border-y border-foreground/15">
        <ChecklistRow title="Source control" done={repositoryConnected}>
          {repositoryConnected ? null : (
            <SetupSessionSourceControlCardBody
              sourceControlSetup={status.sourceControlSetup}
              explicitlySelectedProvider={
                status.setupNewState.sourceControlProvider
              }
              buildReturnPath={buildSourceControlReturnPath}
              presentation="checklist"
            />
          )}
        </ChecklistRow>
        <ChecklistRow
          title="Integrations"
          optional
          done={
            integrations
              ? SETUP_INTEGRATION_IDS.some((id) =>
                  connectedIntegrationIds.has(id),
                )
              : null
          }
        >
          {/* In two columns each line belongs to the row below it, so that none
              is left over under the last entry of a column. */}
          <div className="text-sm sm:[&_ul]:grid sm:[&_ul]:grid-cols-2 sm:[&_ul]:gap-x-8 [&_li]:border-foreground/15 sm:[&_li]:border-t sm:[&_li]:border-b-0 sm:[&_li:nth-child(-n+2)]:border-t-0">
            <SetupIntegrationList
              // Without any, the list explains that they are turned off.
              integrationIds={
                integrationsUnavailable ? [] : SETUP_INTEGRATION_IDS
              }
              connectedIntegrationIds={connectedIntegrationIds}
              hideConnected={false}
            />
          </div>
        </ChecklistRow>
        <ChecklistRow title="Sandbox" done={sandboxReady}>
          {sandboxReady ? null : (
            <SetupSandboxCard forceVisible presentation="checklist" />
          )}
        </ChecklistRow>
        <ChecklistRow
          title="Starter tasks"
          optional
          done={startedStarterTasks?.length ? true : null}
        >
          <ManualStarterTasks
            repositoryConnected={repositoryConnected}
            sandboxReady={sandboxReady}
            inferenceReady={status.modelSetup.setupSatisfied}
          />
        </ChecklistRow>
      </ul>

      <div className="space-y-6">
        <div className="space-y-2">
          <FinishSetupButton disabled={starting} />
          <p className="text-sm text-muted-foreground">
            Until you finish setup, anyone with the setup link can join as an
            administrator.
          </p>
          {repositoryConnected ? (
            <p className="text-sm text-muted-foreground">
              Automatic pull request reviews stay as they are. You can change
              them in Automations.
            </p>
          ) : null}
        </div>

        {status.modelSetup.setupSatisfied ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              loading={starting}
              onClick={() => startGuided.mutate()}
            >
              Use guided setup
            </Button>
            <p className="text-sm text-muted-foreground">
              This uses{' '}
              {getProviderLabel(
                status.modelSetup,
                status.setupNewState.modelProvider,
              )}
              .
            </p>
            {startGuided.isError ? (
              <SetupStartError
                title="The setup conversation could not be started."
                error={startGuided.error}
              />
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            To use guided setup, configure an inference provider in{' '}
            <Link
              href="/settings/models"
              className="text-secondary-foreground underline hover:text-foreground"
            >
              Settings &gt; Models
            </Link>
            .
          </p>
        )}
      </div>
    </div>
  );
}
