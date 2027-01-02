import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { publicProcedure } from '../trpc';

const cancelTaskInputSchema = z
  .object({
    cancelledBy: z
      .object({
        name: z.string().trim().min(1).max(200).optional(),
        source: z.string().trim().min(1).max(50).optional(),
      })
      .optional(),
    terminate: z.boolean().optional(),
  })
  .optional();

export const cancelTask = publicProcedure
  .input(cancelTaskInputSchema)
  .mutation(async ({ ctx, input }) => {
    if (!ctx.harnessManager) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Harness manager is not available',
      });
    }

    ctx.harnessManager.cancelTask({
      ...(input?.cancelledBy ? { cancelledBy: input.cancelledBy } : {}),
      ...(input?.terminate ? { terminate: true } : {}),
    });

    return { success: true };
  });
