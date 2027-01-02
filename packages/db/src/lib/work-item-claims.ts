import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import type { SQLWrapper } from 'drizzle-orm';
import type { WorkItemStatus } from '@roomote/types';

import { type DatabaseOrTransaction } from '../db';
import { workItems } from '../schema';

export const WORK_ITEM_LAUNCH_STALE_CLAIM_MS = 10 * 60 * 1000;

export type ClaimedWorkItem = Omit<
  typeof workItems.$inferSelect,
  'launchClaimedAt'
> & { launchClaimedAt: Date };

export async function claimWorkItem(
  tx: DatabaseOrTransaction,
  params: {
    id: string;
    staleClaimMs?: number;
    additionalClaimableStatuses?: readonly WorkItemStatus[];
    extraConditions?: readonly SQLWrapper[];
  },
): Promise<ClaimedWorkItem | null> {
  const now = new Date();
  const staleClaimThreshold = new Date(
    now.getTime() - (params.staleClaimMs ?? WORK_ITEM_LAUNCH_STALE_CLAIM_MS),
  );

  const claimableStatusPredicates = [
    eq(workItems.status, 'open'),
    ...(params.additionalClaimableStatuses &&
    params.additionalClaimableStatuses.length > 0
      ? [inArray(workItems.status, [...params.additionalClaimableStatuses])]
      : []),
    and(
      eq(workItems.status, 'launching'),
      lte(workItems.launchClaimedAt, staleClaimThreshold),
    ),
  ];

  const [claimed] = await tx
    .update(workItems)
    .set({ status: 'launching', launchClaimedAt: now, updatedAt: now })
    .where(
      and(
        eq(workItems.id, params.id),
        isNull(workItems.launchedTaskId),
        or(...claimableStatusPredicates),
        ...(params.extraConditions ?? []),
      ),
    )
    .returning();

  return (claimed as ClaimedWorkItem | undefined) ?? null;
}

export async function releaseWorkItemClaim(
  tx: DatabaseOrTransaction,
  params: {
    id: string;
    claimedAt: Date;
    clearDismissedAt?: boolean;
    extraConditions?: readonly SQLWrapper[];
  },
): Promise<boolean> {
  const now = new Date();
  const [released] = await tx
    .update(workItems)
    .set({
      status: 'open',
      launchClaimedAt: null,
      ...(params.clearDismissedAt ? { dismissedAt: null } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(workItems.id, params.id),
        eq(workItems.status, 'launching'),
        eq(workItems.launchClaimedAt, params.claimedAt),
        ...(params.extraConditions ?? []),
      ),
    )
    .returning({ id: workItems.id });

  return Boolean(released);
}

export async function finalizeWorkItemLaunched(
  tx: DatabaseOrTransaction,
  params: {
    id: string;
    taskId: string | null;
    claimedAt: Date;
    clearLaunchError?: boolean;
    clearDismissedAt?: boolean;
    targetEnvironmentId?: string;
  },
): Promise<boolean> {
  const now = new Date();
  const [updated] = await tx
    .update(workItems)
    .set({
      status: 'launched',
      launchedTaskId: params.taskId,
      launchedAt: now,
      launchClaimedAt: null,
      ...(params.clearLaunchError ? { launchError: null } : {}),
      ...(params.clearDismissedAt ? { dismissedAt: null } : {}),
      ...(params.targetEnvironmentId
        ? { targetEnvironmentId: params.targetEnvironmentId }
        : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(workItems.id, params.id),
        eq(workItems.status, 'launching'),
        eq(workItems.launchClaimedAt, params.claimedAt),
      ),
    )
    .returning({ id: workItems.id });

  return Boolean(updated);
}
