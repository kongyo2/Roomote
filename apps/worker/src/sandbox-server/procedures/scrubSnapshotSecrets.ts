import { TRPCError } from '@trpc/server';

import { scrubSandboxSecretsBeforeSnapshot } from '../../commands/utils/scrub-sandbox-secrets';

import { publicProcedure } from '../trpc';

export const scrubSnapshotSecrets = publicProcedure.mutation(
  async ({ ctx }) => {
    const { failedSteps } = await scrubSandboxSecretsBeforeSnapshot(
      ctx.harnessLogger ?? console,
      ctx.taskRuntime ?? {},
    );

    if (failedSteps.length > 0) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Pre-snapshot scrub failed to ${failedSteps.join('; ')}`,
      });
    }

    return { success: true };
  },
);
