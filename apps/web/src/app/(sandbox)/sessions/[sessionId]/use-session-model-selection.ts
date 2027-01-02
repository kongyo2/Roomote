'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { toast } from 'sonner';

import type { ReasoningEffort } from '@roomote/types';

import { useTRPCClient } from '@/trpc/client';

export type SessionModelSelection = {
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
};

export function useSessionModelSelection({
  sessionId,
  model,
  reasoningEffort,
}: SessionModelSelection & { sessionId: string }) {
  const trpcClient = useTRPCClient();
  const [selection, setSelection] = useState<SessionModelSelection>({
    model,
    reasoningEffort,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [refreshRequest, refresh] = useReducer((count: number) => count + 1, 0);
  const settledRefreshRequestRef = useRef(refreshRequest);

  const [rendered, setRendered] = useState({ model, reasoningEffort });
  if (
    rendered.model !== model ||
    rendered.reasoningEffort !== reasoningEffort
  ) {
    setRendered({ model, reasoningEffort });
    refresh();
  }

  useEffect(() => {
    if (isSaving || refreshRequest === settledRefreshRequestRef.current) {
      return;
    }

    let current = true;
    const readStoredSelection = async () => {
      let stored: SessionModelSelection | null = null;
      try {
        stored = await trpcClient.fastSessions.messages.query({ sessionId });
      } catch {
        // Keep showing the known settings; the next refresh reads them again.
      }
      if (!current) return;
      settledRefreshRequestRef.current = refreshRequest;
      if (stored) {
        setSelection({
          model: stored.model,
          reasoningEffort: stored.reasoningEffort,
        });
      }
    };
    void readStoredSelection();

    return () => {
      current = false;
    };
  }, [isSaving, refreshRequest, sessionId, trpcClient]);

  const updateSelection = useCallback(
    async (changes: Partial<SessionModelSelection>) => {
      const previous = selection;
      setSelection({ ...previous, ...changes });
      setIsSaving(true);
      try {
        await trpcClient.fastSessions.updateModelSelection.mutate({
          sessionId,
          ...changes,
        });
      } catch (error) {
        setSelection(previous);
        toast.error(
          error instanceof Error
            ? error.message
            : 'Failed to update the model settings',
        );
      } finally {
        setIsSaving(false);
      }
    },
    [selection, sessionId, trpcClient],
  );

  return { selection, isSaving, updateSelection, refresh };
}
