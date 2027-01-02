'use client';

import { type ReactNode, useEffect, useRef } from 'react';

import {
  type RunStatus,
  type CodingHarness,
  ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
  type TaskPhase,
  type TaskStatusEvent,
} from '@roomote/types';

import {
  SandboxHistoryControlsContext,
  SandboxHistoryReadyContext,
  SandboxStoreContext,
} from './SandboxProvider';
import { createSandboxStore } from './use-sandbox-store';
import type { TaskMessageEnvelopesQueryState } from './use-task-message-envelopes';
import { shouldMarkTrailingAssistantCompletion } from './trailing-assistant-completion';

function getHistoricalTaskStatus(
  taskPhase: TaskPhase | null | undefined,
): TaskStatusEvent | null {
  if (!taskPhase) {
    return null;
  }

  return {
    phase: taskPhase,
    taskStateEvent: null,
    sessionId: undefined,
    isConnected: false,
    sleepRemainingMs: null,
    lastErrorMessage: undefined,
  };
}

interface HistoricalSandboxProviderProps {
  taskId: string | null;
  history: TaskMessageEnvelopesQueryState;

  harness: CodingHarness;

  taskStatus?: RunStatus | null;
  taskPhase?: TaskPhase | null;

  children: ReactNode;
}

export function HistoricalSandboxProvider({
  taskId,
  history,
  harness,
  taskStatus,
  taskPhase,
  children,
}: HistoricalSandboxProviderProps) {
  const storeRef = useRef<ReturnType<typeof createSandboxStore>>(undefined);
  const persistedTaskStatus = getHistoricalTaskStatus(taskPhase);
  void harness;

  if (!storeRef.current) {
    const store = createSandboxStore();
    store.getState()._setTaskStatus(persistedTaskStatus);
    storeRef.current = store;
  }

  const store = storeRef.current;

  useEffect(() => store.getState()._setReadOnly(true), [store]);

  useEffect(
    () => store.getState()._setProtocol(ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL),
    [store],
  );

  useEffect(
    () => store.getState()._setTaskStatus(persistedTaskStatus),
    [store, persistedTaskStatus],
  );

  useEffect(() => {
    if (history.data) {
      store.getState()._loadAcpHistory(history.data, {
        markTrailingAssistantCompletion: shouldMarkTrailingAssistantCompletion({
          taskStatus,
          taskPhase,
        }),
      });
    }
  }, [store, history.data, taskStatus, taskPhase]);

  const isPending = history.isPending;
  const historyControls = {
    isError: history.isError,
    isRetrying: history.isFetching ?? history.isPending ?? false,
    retry: history.refetch ?? (async () => undefined),
    hasOlderMessages: history.hasOlderMessages ?? false,
    isFetchingOlderMessages: history.isFetchingOlderMessages ?? false,
    olderMessagesError: history.olderMessagesError ?? null,
    fetchOlderMessages: history.fetchOlderMessages ?? (async () => false),
  };

  return (
    <SandboxHistoryControlsContext.Provider value={historyControls}>
      <SandboxHistoryReadyContext.Provider value={!isPending || !taskId}>
        <SandboxStoreContext.Provider value={store}>
          {children}
        </SandboxStoreContext.Provider>
      </SandboxHistoryReadyContext.Provider>
    </SandboxHistoryControlsContext.Provider>
  );
}
