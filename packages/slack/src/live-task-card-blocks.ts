import { convertMarkdownToRichText } from './markdown-rich-text';
import type { SlackTaskStreamStatus } from './slack-notifier';
import { truncateWithEllipsis } from './truncate';

export const SLACK_LIVE_TASK_CARD_MESSAGE_MAX_CHARS = 4000;

export const SLACK_SESSION_LIVE_TASK_CARD_MESSAGES = {
  completed: 'Ready.',
  canceled: 'Stopped.',
  failed: 'Stopped because of an error.',
  trackingUnavailable:
    'Live updates are unavailable; open Roomote to follow progress.',
} as const;

export interface SlackLiveTaskCardContent {
  taskUpdateId: string;
  title: string;
  status: SlackTaskStreamStatus;
  details?: string;
  output?: string;
  taskUrl?: string;
}

export function buildSlackLiveTaskCardBlocks(
  content: SlackLiveTaskCardContent,
): { text: string; blocks: unknown[] } {
  const details = content.details
    ? truncateWithEllipsis(
        content.details,
        SLACK_LIVE_TASK_CARD_MESSAGE_MAX_CHARS,
      )
    : undefined;
  const output = content.output
    ? truncateWithEllipsis(
        content.output,
        SLACK_LIVE_TASK_CARD_MESSAGE_MAX_CHARS,
      )
    : undefined;

  return {
    text: [
      content.title,
      output ?? details,
      content.taskUrl ? `<${content.taskUrl}|Open in Roomote>` : undefined,
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n'),
    blocks: [
      {
        type: 'task_card',
        block_id: `${content.taskUpdateId}-card`,
        task_id: content.taskUpdateId,
        title: content.title,
        status: content.status,
        ...(details ? { details: convertMarkdownToRichText(details) } : {}),
        ...(output ? { output: convertMarkdownToRichText(output) } : {}),
        ...(content.taskUrl
          ? {
              sources: [
                {
                  type: 'url',
                  url: content.taskUrl,
                  text: 'Open in Roomote',
                },
              ],
            }
          : {}),
      },
    ],
  };
}
