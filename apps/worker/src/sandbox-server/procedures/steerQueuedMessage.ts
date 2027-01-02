import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { publicProcedure } from '../trpc';

export const steerQueuedMessage = publicProcedure
  .input(
    z.object({
      queuedMessageId: z.string().min(1),
    }),
  )
  .mutation(({ input, ctx }) => {
    if (!ctx.harnessManager) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Harness manager is not available',
      });
    }

    if (!ctx.harnessManager.steerQueuedMessage(input.queuedMessageId)) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Queued message not found',
      });
    }

    return { success: true };
  });
