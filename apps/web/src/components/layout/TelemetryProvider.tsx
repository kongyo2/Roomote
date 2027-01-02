'use client';

import { Suspense, useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

import { useUser } from '@/hooks/useUser';

function TelemetryPageViews() {
  const { user } = useUser();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const enabled = user?.anonymousAnalyticsEnabled === true;

  useEffect(() => {
    if (!enabled || !pathname) {
      return;
    }

    void import('@/lib/telemetry/tracker').then((tracker) =>
      tracker.trackPageview(pathname, search),
    );
  }, [enabled, pathname, search]);

  return null;
}

export function TelemetryProvider() {
  return (
    <Suspense fallback={null}>
      <TelemetryPageViews />
    </Suspense>
  );
}
