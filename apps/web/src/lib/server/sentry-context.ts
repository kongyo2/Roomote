import * as Sentry from '@sentry/nextjs';

interface SentryUserContext {
  id: string;
}

export function setSentryUserContext(context: SentryUserContext) {
  Sentry.setUser({
    id: context.id,
  });
}
