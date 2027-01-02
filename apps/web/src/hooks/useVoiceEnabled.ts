'use client';

import { useEffect, useState } from 'react';

import { useTRPCClient } from '@/trpc/client';

export function useVoiceEnabled(): boolean {
  const trpcClient = useTRPCClient();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    trpcClient.voice.status
      .query()
      .then((voiceStatus) => {
        if (!cancelled) {
          setEnabled(voiceStatus.enabled);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [trpcClient]);

  return enabled;
}
