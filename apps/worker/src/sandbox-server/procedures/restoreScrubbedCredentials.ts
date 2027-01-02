import { TRPCError } from '@trpc/server';

import { releaseCredentialWriteBarrier } from '../../lib/credential-write-barrier';
import { refreshGitHubToken } from '../../run-task/polling/github-token-refresh';

import { applyDeploymentEnvVarsReload } from './reloadDeploymentEnvVars';
import { publicProcedure } from '../trpc';

export const restoreScrubbedCredentials = publicProcedure.mutation(
  async ({ ctx }) => {
    if (!ctx.runId) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Task run context is required',
      });
    }

    const { runId, workerEnv, harness } = ctx;
    const logger = ctx.harnessLogger ?? console;

    releaseCredentialWriteBarrier();

    const failedSteps: string[] = [];

    const tokenRefresh = await refreshGitHubToken({ runId, logger });

    if (!tokenRefresh.source) {
      failedSteps.push('refresh source-control token files');
    }

    if (workerEnv) {
      try {
        await applyDeploymentEnvVarsReload({
          runId,
          workerEnv,
          harness,
        });
      } catch (error) {
        logger.warn(
          `[restoreScrubbedCredentials] Failed to reload deployment env vars: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        failedSteps.push('reload deployment env vars');
      }
    } else {
      failedSteps.push('reload deployment env vars (worker env unavailable)');
    }

    if (failedSteps.length > 0) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Credential restore failed to ${failedSteps.join('; ')}`,
      });
    }

    return { success: true };
  },
);
