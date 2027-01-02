'use client';

import {
  formatTriedModelsText,
  getSubagentModelsFailedFromMessageData,
} from '@roomote/types';

import { OctagonAlert } from '@/components/system';
import { Tool, ToolContent, ToolHeader } from '@/components/ai-elements';

export function SubagentModelsFailedMessage({
  data,
}: {
  data: Record<string, unknown>;
}) {
  const failure = getSubagentModelsFailedFromMessageData(data);
  if (!failure) return null;

  return (
    <Tool
      defaultOpen={false}
      className="callout-destructive my-1 rounded-lg px-3.5 py-2.5"
      data-testid="subagent-models-failed"
    >
      <ToolHeader
        action="Subagent failed"
        icon={OctagonAlert}
        state="output-error"
        className="text-destructive [&_.size-3]:size-4 [&_span]:font-semibold"
      />
      <ToolContent className="pl-6 text-sm text-muted-foreground wrap-break-word [&_p]:my-1!">
        <p>Subagent: {failure.agentType}</p>
        <p className="text-foreground">Error: {failure.errorSummary}</p>
        <p>{formatTriedModelsText(failure.modelsTried)}</p>
      </ToolContent>
    </Tool>
  );
}
