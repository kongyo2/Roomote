'use client';

import { createContext, useContext, type ReactNode } from 'react';

export type SlackMentionScope =
  | { kind: 'task'; taskId: string }
  | { kind: 'session'; sessionId: string };

interface SlackMentionContextValue {
  scope: SlackMentionScope | null;
}

const DEFAULT_SLACK_MENTION_CONTEXT: SlackMentionContextValue = {
  scope: null,
};

const SlackMentionContext = createContext<SlackMentionContextValue>(
  DEFAULT_SLACK_MENTION_CONTEXT,
);

export function SlackMentionProvider({
  children,
  scope,
}: {
  children: ReactNode;
  scope: SlackMentionScope | null | undefined;
}) {
  return (
    <SlackMentionContext.Provider value={{ scope: scope ?? null }}>
      {children}
    </SlackMentionContext.Provider>
  );
}

export function useSlackMentionContext() {
  return useContext(SlackMentionContext);
}
