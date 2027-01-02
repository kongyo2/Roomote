import { z } from 'zod';

import { db, userApiKeys, eq, and } from '@roomote/db/server';
import { decryptText } from '@roomote/db/encryption';

import { authenticatedProcedure, router } from '../trpc';
import { resolveActorScopedUserContext } from '../lib/auth';

export const userApiKeysRouter = router({
  hasKey: authenticatedProcedure
    .input(z.object({ provider: z.string() }))
    .query(async ({ ctx, input }) => {
      const { userId } = await resolveActorScopedUserContext(ctx.auth);

      if (!userId) {
        return false;
      }

      const row = await db.query.userApiKeys.findFirst({
        where: and(
          eq(userApiKeys.userId, userId),
          eq(userApiKeys.provider, input.provider),
        ),
        columns: {
          id: true,
        },
      });

      return row != null;
    }),

  getDecryptedKey: authenticatedProcedure
    .input(z.object({ provider: z.string() }))
    .query(async ({ ctx, input }) => {
      const { userId } = await resolveActorScopedUserContext(ctx.auth);

      if (!userId) {
        return null;
      }

      const row = await db.query.userApiKeys.findFirst({
        where: and(
          eq(userApiKeys.userId, userId),
          eq(userApiKeys.provider, input.provider),
        ),
        columns: {
          apiKey: true,
        },
      });

      if (!row?.apiKey) {
        return null;
      }

      const decrypted = decryptText(row.apiKey);
      return decrypted;
    }),
});
