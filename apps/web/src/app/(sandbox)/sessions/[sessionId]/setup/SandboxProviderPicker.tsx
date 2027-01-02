'use client';

import {
  isComputeOperatorEditableField,
  type ComputeProvider,
  type SetupComputeStatus,
} from '@roomote/types';

import { BrandIcon, Button } from '@/components/system';

const BRAND_ICON_BY_PROVIDER = {
  modal: 'modal',
  docker: 'docker',
  daytona: 'daytona',
  e2b: 'e2b',
  blaxel: 'blaxel',
  box: 'box-sandbox',
  azure: 'azure',
  roomote: 'roomote',
} satisfies Record<ComputeProvider, string>;

export function SandboxProviderPicker({
  computeSetup,
  onContinue,
  disabled = false,
  question = 'Where should I run your tasks?',
}: {
  computeSetup: SetupComputeStatus;
  onContinue: (provider: ComputeProvider) => void;
  disabled?: boolean;
  question?: string;
}) {
  const excludedProviders = new Set(computeSetup.excludedProviders ?? []);
  const availableProviders = computeSetup.providers.filter(
    (provider) =>
      !excludedProviders.has(provider.provider) &&
      (provider.fields.some(isComputeOperatorEditableField) ||
        provider.configSatisfied),
  );

  return (
    <div className="max-w-xl space-y-3">
      <p className="font-medium">{question}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {availableProviders.map((provider) => {
          return (
            <Button
              key={provider.provider}
              type="button"
              onClick={() => onContinue(provider.provider)}
              disabled={disabled}
              variant="outline"
              size="sm"
              className="w-full justify-start gap-3 bg-card text-left"
            >
              <BrandIcon
                icon={BRAND_ICON_BY_PROVIDER[provider.provider]}
                name=""
                className="size-4 shrink-0"
              />
              <span className="min-w-0 grow">
                <span className="block font-medium">{provider.label}</span>
              </span>
              {provider.comment ? (
                <span className="text-xs text-muted-foreground">
                  {provider.comment}
                </span>
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
