'use client';

import { createContext, useContext } from 'react';

export const OpenSessionTaskPanelContext = createContext<
  ((taskId: string) => void) | null
>(null);
export const OpenSessionTasksPanelContext = createContext<(() => void) | null>(
  null,
);
export type SessionArtifactViewerSelection = {
  owner: { taskId: string } | { sessionId: string };
  path: string;
  version?: number;
};
export const OpenSessionArtifactViewerContext = createContext<
  ((selection: SessionArtifactViewerSelection) => void) | null
>(null);
export const SessionRunningTaskCountContext = createContext(0);
export const SessionTaskStateRevisionContext = createContext('');

export function useOpenSessionTaskPanel() {
  return useContext(OpenSessionTaskPanelContext);
}

export function useOpenSessionTasksPanel() {
  return useContext(OpenSessionTasksPanelContext);
}

export function useOpenSessionArtifactViewer() {
  return useContext(OpenSessionArtifactViewerContext);
}

export function useSessionRunningTaskCount() {
  return useContext(SessionRunningTaskCountContext);
}

export function useSessionTaskStateRevision() {
  return useContext(SessionTaskStateRevisionContext);
}
