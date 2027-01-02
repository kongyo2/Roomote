'use client';

import { useState, useEffect } from 'react';

interface GracefulLoadingOptions {
  isPending: boolean;
  data: unknown;
  dependencies?: unknown[];
}

interface GracefulLoadingReturn {
  showContent: boolean;
  isTransitioning: boolean;
}

export function useGracefulLoading({
  isPending,
  data,
  dependencies = [],
}: GracefulLoadingOptions): GracefulLoadingReturn {
  const [showContent, setShowContent] = useState(false);

  useEffect(() => {
    let timeoutId: number;

    if (!isPending && data !== undefined) {
      timeoutId = window.setTimeout(() => setShowContent(true), 400);
    } else {
      setShowContent(false);
    }

    return () => {
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [isPending, data]);

  const dependenciesKey = JSON.stringify(dependencies);

  useEffect(() => setShowContent(false), [dependenciesKey]);

  return {
    showContent,
    isTransitioning: !isPending && !showContent,
  };
}
