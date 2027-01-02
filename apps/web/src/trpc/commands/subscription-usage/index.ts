import { getSubscriptionProviderUsage } from '@roomote/db/server';
import type { SubscriptionProviderUsage } from '@roomote/types';

import type { UserAuthSuccess } from '@/types';

function assertAdmin(auth: UserAuthSuccess): void {
  if (!auth.isAdmin) throw new Error('Unauthorized');
}

export async function getSubscriptionProviderUsageCommand(
  auth: UserAuthSuccess,
): Promise<SubscriptionProviderUsage[]> {
  assertAdmin(auth);
  return getSubscriptionProviderUsage();
}
