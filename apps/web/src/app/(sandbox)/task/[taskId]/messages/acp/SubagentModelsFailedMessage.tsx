'use client';

import {
  formatTriedModelsText,
  getSubagentModelsFailedFromMessageData,
} from '@roomote/types';

import { AlertTriangle } from '@/components/system';
import { Tool, ToolContent, ToolHeader } from '@/components/ai-elements';

export function SubagentModelsFailedMessage({
  data,
}: {
  data: Record<string, unknown>;
}) {
  const failure = getSubagentModelsFailedFromMessageData(data);
  if (!failure) return null;

  return (
    <Tool defaultOpen={false} data-testid="subagent-models-failed">
      <ToolHeader
        action="Subagent failed"
        icon={AlertTriangle}
        state="output-error"
      />
      <ToolContent className="space-y-1 px-4 ml-1.5 mb-4 mt-2 border-l text-sm font-light text-muted-foreground wrap-break-word">
        <p>Subagent: {failure.agentType}</p>
        <p>Error: {failure.errorSummary}</p>
        <p>{formatTriedModelsText(failure.modelsTried)}</p>
      </ToolContent>
    </Tool>
  );
}
