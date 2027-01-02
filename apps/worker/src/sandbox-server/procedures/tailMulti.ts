import { TRPCError } from '@trpc/server';
import { observable } from '@trpc/server/observable';
import { z } from 'zod';

import type { TaggedStreamChunk } from '../types';

import { publicProcedure } from '../trpc';

import { CommandExecutor, type StreamHandle } from '../lib/command-executor';
import { resolveSafeTailFilePath } from '../lib/tail-file-path';

function validateFilePath(filePath: string): void {
  try {
    resolveSafeTailFilePath(filePath);
  } catch (error) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: error instanceof Error ? error.message : 'Invalid path',
    });
  }
}

export const tailMulti = publicProcedure
  .input(
    z.object({
      filePaths: z.array(z.string().min(1)).min(1).max(20),
    }),
  )
  .subscription(({ ctx, input }) => {
    for (const filePath of input.filePaths) {
      validateFilePath(filePath);
    }

    return observable<TaggedStreamChunk>((emit) => {
      let closed = false;
      const controller = new AbortController();
      const handles: StreamHandle[] = [];

      try {
        for (const filePath of input.filePaths) {
          const handle = CommandExecutor.tailStream(filePath, {
            cwd: ctx.workingDirectory,
            timeout: 0,
            signal: controller.signal,
            onChunk: (chunk) => {
              if (closed) return;
              emit.next({ ...chunk, filePath });
            },
          });

          handles.push(handle);
        }
      } catch (err) {
        controller.abort();

        for (const handle of handles) {
          handle.kill();
        }

        throw err;
      }

      return () => {
        closed = true;
        controller.abort();

        for (const handle of handles) {
          handle.kill();
        }
      };
    });
  });
