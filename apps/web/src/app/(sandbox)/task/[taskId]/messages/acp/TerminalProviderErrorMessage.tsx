import {
  formatTriedModelsText,
  getTerminalProviderErrorFromMessageData,
} from '@roomote/types';

import { OctagonAlert } from '@/components/system';

export function TerminalProviderErrorMessage({
  data,
}: {
  data: Record<string, unknown>;
}) {
  const error = getTerminalProviderErrorFromMessageData(data);

  if (!error) {
    return null;
  }

  const modelsTried = formatTriedModelsText(error.modelsTried ?? []);

  return (
    <div
      className="callout-destructive my-1 min-w-0 rounded-lg px-3.5 py-2.5 text-sm"
      data-testid="terminal-provider-error"
      role="alert"
    >
      <div className="flex min-w-0 items-center gap-2 text-destructive">
        <OctagonAlert className="size-4 shrink-0" />
        <p className="my-0! font-semibold">Provider error</p>
      </div>
      <p
        className="mt-1! mb-0! ml-6 text-foreground whitespace-pre-wrap wrap-break-word"
        data-testid="terminal-provider-error-summary"
      >
        {error.errorSummary}
      </p>
      {modelsTried ? (
        <p
          className="mt-1! mb-0! ml-6 text-muted-foreground wrap-break-word"
          data-testid="terminal-provider-error-models"
        >
          {modelsTried}
        </p>
      ) : null}
    </div>
  );
}
