import * as Sentry from '@sentry/nextjs';

import {
  isWebSentryEnabled,
  resolveWebSentryEnvironment,
  resolveWebSentryRelease,
} from '@/lib/sentry-config';

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  enabled: isWebSentryEnabled(),
  environment: resolveWebSentryEnvironment(),
  release: resolveWebSentryRelease(),
  tracesSampleRate: 1,
  debug: false,
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0,

  maxValueLength: 8192,

  integrations: [
    Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true }),
  ],
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
