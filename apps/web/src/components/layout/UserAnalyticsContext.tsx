'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';

import { useUser } from '@/hooks/useUser';

export function UserAnalyticsContext() {
  const { user } = useUser();

  useEffect(() => {
    if (user) {
      Sentry.setUser({
        id: user.userId,
      });
    } else {
      Sentry.setUser(null);
    }
  }, [user]);

  return null;
}
