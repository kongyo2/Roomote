import { Hono } from 'hono';

import { Env } from '@roomote/env';
import type { Variables } from '../../types';
import { buildHealthResponse } from './response';

export const apiLiveness = new Hono<{ Variables: Variables }>();

apiLiveness.get('/', (c) =>
  c.json(
    buildHealthResponse(
      c,
      {
        server: 'api',
        ok: true,
        timestamp: new Date().toISOString(),
      },
      {
        environment: { NODE_ENV: Env.NODE_ENV, APP_ENV: Env.APP_ENV },
      },
    ),
  ),
);
