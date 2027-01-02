'use client';

import { useRef, useState } from 'react';
import { MCP_INTEGRATIONS, SETUP_INTEGRATIONS } from '@roomote/types';

import { Button, CircleCheck } from '@/components/system';
import { Integrations } from '@/components/settings/Integrations';
import { McpIcon } from '@/components/settings/McpIcon';

/**
 * Integrations to connect during first-run setup. Configuration opens in the
 * shared Integrations dialogs without leaving the current page.
 */
export function SetupIntegrationList({
  integrationIds,
  connectedIntegrationIds,
  hideConnected,
}: {
  integrationIds: readonly string[];
  connectedIntegrationIds: ReadonlySet<string>;
  hideConnected: boolean;
}) {
  const [configurationRequest, setConfigurationRequest] = useState<{
    integrationId: string;
    sequence: number;
  } | null>(null);
  const nextConfigurationSequence = useRef(0);
  const integrations = SETUP_INTEGRATIONS.filter(
    (integration) =>
      integrationIds.includes(integration.id) &&
      !(hideConnected && connectedIntegrationIds.has(integration.id)),
  );

  return (
    // Integrations is empty until it explains that the operator turned
    // integrations off, so only that notice takes up space below the list.
    <div className="flex flex-col gap-4 [&>:empty]:hidden">
      <ul className="divide-y divide-border">
        {integrations.map((integration) => {
          const definition = MCP_INTEGRATIONS.find(
            (candidate) => candidate.id === integration.id,
          );
          return (
            <li key={integration.id} className="flex items-center gap-3 py-3">
              {definition ? (
                <McpIcon icon={definition.icon} name={integration.name} />
              ) : null}
              <span className="min-w-0 flex-1 font-medium">
                {integration.name}
              </span>
              {connectedIntegrationIds.has(integration.id) ? (
                <span className="flex h-8 items-center gap-1.5 text-muted-foreground">
                  <CircleCheck className="size-4 shrink-0 text-success" />
                  <span>Connected</span>
                </span>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Connect ${integration.name}`}
                  onClick={() => {
                    nextConfigurationSequence.current += 1;
                    setConfigurationRequest({
                      integrationId: integration.id,
                      sequence: nextConfigurationSequence.current,
                    });
                  }}
                >
                  Connect
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <Integrations
        integrationIds={integrations.map((integration) => integration.id)}
        configurationRequest={configurationRequest}
        showCatalog={false}
      />
    </div>
  );
}
