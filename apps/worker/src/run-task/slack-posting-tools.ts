export const SLACK_POSTING_TOOL_BASENAMES = [
  'send_chat_reply',
  'report_to_parent_session',
  'send_chat_reaction_emoji',
  'send_chat_message',
  'post_to_channel',
  'reply_to_slack_thread',
] as const;

export const SLACK_POSTING_TOOL_EXCLUSIONS: Readonly<Record<string, false>> =
  Object.fromEntries(
    SLACK_POSTING_TOOL_BASENAMES.map((name) => [
      `roomote_${name}`,
      false as const,
    ]),
  );
