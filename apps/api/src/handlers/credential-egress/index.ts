import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import {
  authenticateCredentialEgressPrincipal,
  issueSubstitutes,
  registerWorkload,
  renewLease,
  CredentialEgressRequestError,
  terminateWorkload,
  type CredentialEgressPrincipal,
} from '@roomote/sdk/server/credential-egress';

import type { Variables } from '../../types';

const LOG_PREFIX = '[credential-egress]';

type Env = {
  Variables: Variables & { egressPrincipal: CredentialEgressPrincipal };
};

export function createCredentialEgressControlPlane() {
  const app = new Hono<Env>();

  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ error: 'payload_too_large' }, 413),
    }),
  );

  app.use('*', async (c, next) => {
    const principal = await authenticateCredentialEgressPrincipal(
      c.req.header('authorization'),
    );
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    c.set('egressPrincipal', principal);
    await next();
  });

  async function json(c: { req: { text: () => Promise<string> } }) {
    const text = await c.req.text();
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new CredentialEgressRequestError(400, 'malformed');
    }
  }

  app.onError((error, c) => {
    if (error instanceof CredentialEgressRequestError)
      return c.json({ error: error.code }, error.status);
    console.error(
      `${LOG_PREFIX} ${c.req.method} ${c.req.routePath} failed (${error instanceof Error ? error.name : 'Error'})`,
    );
    return c.json({ error: 'internal_error' }, 500);
  });

  app.post('/workloads', async (c) =>
    c.json(await registerWorkload(await json(c)), 201),
  );
  app.post('/workloads/:workloadId/substitutes', async (c) =>
    c.json(await issueSubstitutes(c.req.param('workloadId'))),
  );
  app.post('/workloads/:workloadId/lease', async (c) =>
    c.json(await renewLease(c.req.param('workloadId'), await json(c))),
  );
  app.delete('/workloads/:workloadId', async (c) =>
    c.json(await terminateWorkload(c.req.param('workloadId'), await json(c))),
  );

  return app;
}

export const credentialEgress = createCredentialEgressControlPlane();
