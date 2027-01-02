import { TRPCError } from '@trpc/server';

import { publicProcedure } from '../trpc';

export const applyTaskModelSettings = publicProcedure.mutation(
  async ({ ctx }) => {
    if (!ctx.applyTaskModelSettingsUpdate) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Model settings updates are not available for this sandbox',
      });
    }

    const { application } = await ctx.applyTaskModelSettingsUpdate();

    return { success: true as const, application };
  },
);
