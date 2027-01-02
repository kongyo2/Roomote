'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { useTelemetry } from '@/hooks/useTelemetry';

export const SUGGESTION_MIN_HISTORY_MESSAGES = 2;

export function useGhostSuggestion({
  suggestion,
  active,
  surface,
  onAccept,
}: {
  suggestion: string | null;
  active: boolean;
  surface: 'home' | 'task' | 'session';
  onAccept: (text: string) => void;
}) {
  const { capture } = useTelemetry();
  const [dismissedSuggestion, setDismissedSuggestion] = useState<string | null>(
    null,
  );
  const suggestionHintId = useId();

  const ghostSuggestion =
    suggestion && suggestion !== dismissedSuggestion && active
      ? suggestion
      : null;

  const acceptGhostSuggestion = useCallback(() => {
    if (!ghostSuggestion) {
      return;
    }

    onAccept(ghostSuggestion);
    capture('composer_suggestion_accepted', { surface });
  }, [ghostSuggestion, onAccept, capture, surface]);

  const dismissGhostSuggestion = useCallback(() => {
    if (!ghostSuggestion) {
      return;
    }

    setDismissedSuggestion(ghostSuggestion);
    capture('composer_suggestion_dismissed', { surface });
  }, [ghostSuggestion, capture, surface]);

  const consumeSuggestion = useCallback(() => {
    if (suggestion) {
      setDismissedSuggestion(suggestion);
    }
  }, [suggestion]);

  const handleSuggestionKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!ghostSuggestion || event.nativeEvent.isComposing) {
        return false;
      }

      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        acceptGhostSuggestion();
        return true;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        dismissGhostSuggestion();
        return true;
      }

      return false;
    },
    [ghostSuggestion, acceptGhostSuggestion, dismissGhostSuggestion],
  );

  const handleSuggestionPointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();

      if (event.pointerType === 'touch') {
        acceptGhostSuggestion();
      }
    },
    [acceptGhostSuggestion],
  );

  const lastShownSuggestionRef = useRef<string | null>(null);
  useEffect(() => {
    if (ghostSuggestion && lastShownSuggestionRef.current !== ghostSuggestion) {
      lastShownSuggestionRef.current = ghostSuggestion;
      capture('composer_suggestion_shown', { surface });
    }
  }, [ghostSuggestion, capture, surface]);

  return {
    ghostSuggestion,
    suggestionHintId,
    acceptGhostSuggestion,
    dismissGhostSuggestion,
    consumeSuggestion,
    handleSuggestionKeyDown,
    handleSuggestionPointerDown,
  };
}
