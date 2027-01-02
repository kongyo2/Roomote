import { fetchRequestHandler } from '@trpc/server/adapters/fetch';

import { createContext } from '@/trpc/init';
import {
  buildAuthServerTiming,
  buildHandlerServerTiming,
  describeRequestProcedures,
  logRequestTiming,
  withResponseCompletionTiming,
} from '@/trpc/request-timing';
import { appRouter as router } from '@/trpc/routers/_app';

export const runtime = 'nodejs';
export const maxDuration = 800;

const handler = async (req: Request) => {
  const handlerStartedAt = performance.now();
  let authMs: number | null = null;

  const response = await fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router,
    createContext: async () => {
      const contextStartedAt = performance.now();

      try {
        return await createContext({ allowSessionRefresh: true });
      } finally {
        authMs = performance.now() - contextStartedAt;
      }
    },
    responseMeta: ({ paths }) => {
      const authTiming = buildAuthServerTiming(authMs);
      const headers: Record<string, string> = {};

      if (authTiming) {
        headers['server-timing'] = authTiming;
      }
      if (
        paths?.some((path) =>
          [
            'automations.getCustomAutomationWebhook',
            'automations.setCustomAutomationWebhookEnabled',
            'automations.rotateCustomAutomationWebhook',
            'automations.getBuiltInAutomationWebhook',
            'automations.setBuiltInAutomationWebhookEnabled',
            'automations.rotateBuiltInAutomationWebhook',
          ].includes(path),
        )
      ) {
        headers['cache-control'] = 'no-store, private';
        headers['referrer-policy'] = 'no-referrer';
      }

      return Object.keys(headers).length > 0 ? { headers } : {};
    },
  });

  const handlerMs = performance.now() - handlerStartedAt;

  try {
    response.headers.append(
      'server-timing',
      buildHandlerServerTiming(handlerMs),
    );
  } catch {
    // Immutable headers are not worth failing a request over.
  }

  const url = new URL(req.url);
  const { procedures, batch } = describeRequestProcedures(url);

  return withResponseCompletionTiming(response, () => {
    logRequestTiming({
      path: url.pathname,
      procedures,
      batch,
      authMs,
      handlerMs,
      totalMs: performance.now() - handlerStartedAt,
      status: response.status,
    });
  });
};

export { handler as GET, handler as POST };
