import type { McpAuth } from '../mcp/middleware';

import { db, eq, users } from '@roomote/db/server';

export async function getMembershipRole(auth: McpAuth): Promise<string | null> {
  if (!auth.userId) {
    return null;
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, auth.userId),
    columns: { role: true, deletedAt: true },
  });

  if (!user || user.deletedAt != null) {
    return null;
  }

  return user.role === 'admin' ? 'org:admin' : 'org:member';
}
