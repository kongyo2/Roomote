import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { INTEGRATION_TOOL_USER_REQUEST_MAX_CHARS } from '@roomote/types';

import {
  getTaskToolApprovalStatus,
  requestTaskToolApproval,
} from '../lib/task-tool-approvals';
import { findTaskRunByRunTokenClaims } from '../lib/task-runs/find-task-run';
import { resolveActorScopedUserContext } from '../lib/auth/resolve-actor-scoped-user';
import { authenticatedProcedure, isRunToken, router } from '../trpc';
import { resolveTaskRunMcpServerConfigs } from './mcp-connections';

const taskRunProcedure = authenticatedProcedure.use(async ({ ctx, next }) => {
  if (!isRunToken(ctx.auth) || !(await findTaskRunByRunTokenClaims(ctx.auth))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'This endpoint is only available to a running task',
    });
  }
  return next({ ctx: { ...ctx, auth: ctx.auth, runId: ctx.auth.runId } });
});

export function resolveIntegrationProxyAccess(
  req: unknown,
): { origin: string; authorization: string } | undefined {
  const request = req as
    | { url?: unknown; headers?: unknown; raw?: { headers?: unknown } }
    | undefined;
  const headers = (request?.raw?.headers ?? request?.headers) as
    | { get?: unknown }
    | undefined;
  const authorization =
    typeof headers?.get === 'function'
      ? (headers.get as (name: string) => unknown).call(
          headers,
          'authorization',
        )
      : undefined;
  if (typeof request?.url !== 'string' || typeof authorization !== 'string') {
    return undefined;
  }
  try {
    return { origin: new URL(request.url).origin, authorization };
  } catch {
    return undefined;
  }
}

export const toolApprovalsRouter = router({
  request: taskRunProcedure
    .input(
      z
        .object({
          integrationId: z.string().min(1).max(200),
          toolName: z.string().min(1).max(200),
          nativeRequestId: z.string().min(1).max(200),
          args: z.unknown().optional(),
          userRequest: z
            .string()
            .max(INTEGRATION_TOOL_USER_REQUEST_MAX_CHARS)
            .optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) =>
      requestTaskToolApproval({
        runId: ctx.runId,
        actingUserId: (await resolveActorScopedUserContext(ctx.auth)).userId,
        resolveServers: () => resolveTaskRunMcpServerConfigs(ctx.auth, ctx.req),
        integrationProxy: resolveIntegrationProxyAccess(ctx.req),
        ...input,
      }),
    ),

  status: taskRunProcedure
    .input(z.object({ approvalId: z.guid() }).strict())
    .query(async ({ ctx, input }) => ({
      status: await getTaskToolApprovalStatus({
        runId: ctx.runId,
        approvalId: input.approvalId,
      }),
    })),
});
