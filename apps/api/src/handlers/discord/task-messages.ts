import { normalizeKickoffMessage } from '@roomote/communication/chat-messages';

export function discordTaskButtons(input: {
  runId: number;
  taskUrl: string | null;
}) {
  return [
    ...(input.taskUrl ? [[{ text: 'Follow', url: input.taskUrl }]] : []),
    [
      {
        text: 'Cancel',
        callbackData: `discord:cancel:${input.runId}`,
      },
    ],
  ];
}

export function discordTaskAcknowledgementText(input: {
  workspaceDisplayName: string;
  taskUrl: string | null;
  kickoffMessage?: string | null;
}): string {
  const kickoff = normalizeKickoffMessage(input.kickoffMessage);
  if (kickoff) {
    return kickoff;
  }

  return input.taskUrl
    ? `Started a task in ${input.workspaceDisplayName}.`
    : `Queued a task in ${input.workspaceDisplayName}.`;
}
