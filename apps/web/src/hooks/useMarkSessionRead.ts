'use client';

import { useEffect, useRef } from 'react';

import { useTRPCClient } from '@/trpc/client';

export function useMarkSessionRead(sessionId: string) {
  const trpc = useTRPCClient();
  const lastRunAtRef = useRef(0);

  useEffect(() => {
    const markRead = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastRunAtRef.current < 1_000) return;
      lastRunAtRef.current = now;
      void trpc.sessions.markRead.mutate({ sessionId });
    };
    markRead();
    window.addEventListener('focus', markRead);
    document.addEventListener('visibilitychange', markRead);
    return () => {
      window.removeEventListener('focus', markRead);
      document.removeEventListener('visibilitychange', markRead);
    };
  }, [sessionId, trpc]);
}
