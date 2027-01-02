'use client';

import {
  getModelFallbackNoticeFromMessageData,
  TASK_MODEL_ROLE_DISPLAY_NAMES,
} from '@roomote/types';

import { ArrowRightLeft } from '@/components/system';
import { Tool, ToolContent, ToolHeader } from '@/components/ai-elements';

export function ModelFallbackNoticeMessage({
  data,
}: {
  data: Record<string, unknown>;
}) {
  const notice = getModelFallbackNoticeFromMessageData(data);
  if (!notice) return null;

  return (
    <Tool defaultOpen={false} data-testid="model-fallback-notice">
      <ToolHeader
        action="Switching to fallback model"
        icon={ArrowRightLeft}
        state="output-available"
        className="text-warning [&_span]:font-medium"
      />
      <ToolContent className="px-4 ml-1.5 mb-4 mt-2 border-l border-warning text-sm text-muted-foreground [&_p]:my-1!">
        <p>Role: {TASK_MODEL_ROLE_DISPLAY_NAMES[notice.role]}</p>
        <p>Failed provider: {notice.fromProvider}</p>
        <p>Failed model: {notice.fromModelId}</p>
        <p>Error: {notice.errorSummary}</p>
        <p>
          Switched to: {notice.toModelId}
          {notice.toReasoningEffort ? ` (${notice.toReasoningEffort})` : ''}
        </p>
      </ToolContent>
    </Tool>
  );
}
