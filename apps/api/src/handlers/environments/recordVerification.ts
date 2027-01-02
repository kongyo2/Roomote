import type { Context } from 'hono';

import {
  db,
  environments,
  eq,
  recordEnvironmentVerification,
  taskRuns,
} from '@roomote/db/server';
import { getEnvironmentDefinitionIdFromPayload } from '@roomote/types';

import type { Variables } from '../../types';
import type { McpAuth } from '../mcp/middleware';
import { logHandlerError } from '../utils';

const MAX_VERIFICATION_ERROR_LENGTH = 2_000;

export function sanitizeVerificationError(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const withoutSecrets = raw
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return false;
      }
      return !/^(?:-\s*)?(?:export\s+)?[A-Za-z0-9_.-]{2,}\s*[:=]\s*\S/.test(
        trimmed,
      );
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!withoutSecrets) {
    return null;
  }

  return withoutSecrets.length > MAX_VERIFICATION_ERROR_LENGTH
    ? `${withoutSecrets.slice(0, MAX_VERIFICATION_ERROR_LENGTH - 1)}…`
    : withoutSecrets;
}

function extractRunId(auth: McpAuth): number | null {
  return 'runId' in auth.authContext ? auth.authContext.runId : null;
}

async function resolveVerificationCaller(
  auth: McpAuth,
  targetEnvironmentId: string,
): Promise<{ taskId: string } | null> {
  const runId = extractRunId(auth);

  if (!runId) {
    return null;
  }

  const taskRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
    columns: { taskId: true, payload: true },
  });

  if (!taskRun?.taskId) {
    return null;
  }

  if (!taskRun.payload || typeof taskRun.payload !== 'object') {
    return null;
  }

  const payload = taskRun.payload as Record<string, unknown>;
  const marker = payload.verifiesEnvironmentId;

  const authorizedEnvironmentId =
    typeof marker === 'string' && marker.trim().length > 0
      ? marker.trim()
      :
        getEnvironmentDefinitionIdFromPayload(payload);

  if (
    !authorizedEnvironmentId ||
    authorizedEnvironmentId !== targetEnvironmentId
  ) {
    return null;
  }

  return { taskId: taskRun.taskId };
}

export async function recordVerification(
  c: Context<{ Variables: Variables & { mcpAuth: McpAuth } }>,
): Promise<Response> {
  const auth = c.get('mcpAuth');
  const id = c.req.param('id');

  if (!id) {
    return c.json({ error: 'Environment id is required' }, 400);
  }

  let body: unknown;

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Request body is required' }, 400);
  }

  const requestBody = body as {
    success?: unknown;
    error?: unknown;
  };

  if (typeof requestBody.success !== 'boolean') {
    return c.json({ error: 'success must be a boolean' }, 400);
  }

  const caller = await resolveVerificationCaller(auth, id);

  if (!caller) {
    return c.json(
      {
        error:
          'This task is not authorized to record verification for this environment.',
      },
      403,
    );
  }

  try {
    const environment = await db.query.environments.findFirst({
      where: eq(environments.id, id),
      columns: { id: true },
    });

    if (!environment) {
      return c.json({ error: 'Environment not found' }, 404);
    }

    const sanitizedError = requestBody.success
      ? null
      : sanitizeVerificationError(requestBody.error);

    const { recorded } = await recordEnvironmentVerification(db, {
      environmentId: id,
      verificationTaskId: caller.taskId,
      success: requestBody.success,
      error: sanitizedError,
    });

    if (!recorded) {
      return c.json(
        {
          error:
            'Verification result rejected: it does not match the current verification attempt for this environment.',
        },
        409,
      );
    }

    return c.json({
      success: true,
      environmentId: id,
      isVerified: requestBody.success,
    });
  } catch (error) {
    logHandlerError('recordVerification', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to record verification',
      },
      500,
    );
  }
}
