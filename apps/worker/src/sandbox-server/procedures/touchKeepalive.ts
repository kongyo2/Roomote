import { publicProcedure } from '../trpc';

export const touchKeepalive = publicProcedure.mutation(({ ctx }) => {
  ctx.harnessManager?.touchKeepalive();
  return { success: true };
});
