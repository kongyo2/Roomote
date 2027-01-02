import { getProviderCreditBalances } from '@roomote/db/server';
import type { ProviderCreditBalance } from '@roomote/types';

import type { UserAuthSuccess } from '@/types';

function assertAdmin(auth: UserAuthSuccess): void {
  if (!auth.isAdmin) throw new Error('Unauthorized');
}

export async function getProviderCreditBalancesCommand(
  auth: UserAuthSuccess,
): Promise<ProviderCreditBalance[]> {
  assertAdmin(auth);
  return getProviderCreditBalances();
}
