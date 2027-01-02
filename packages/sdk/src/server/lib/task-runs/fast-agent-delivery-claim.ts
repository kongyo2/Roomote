import { type SQL, sql, taskRuns } from '@roomote/db/server';

const DELIVERY_LEASE_MS = 15 * 60 * 1000;

export function getDeliveryClaimExpiry(marker: unknown): Date | null {
  if (typeof marker !== 'string' || !/^delivering:\d+$/.test(marker))
    return null;
  const expiry = new Date(
    Number(marker.slice('delivering:'.length)) + DELIVERY_LEASE_MS + 1,
  );
  return Number.isFinite(expiry.getTime()) ? expiry : null;
}

export function buildDeliveryClaimMarker(): string {
  return `delivering:${Date.now()}`;
}

export function buildFastAgentDeliveringMarker(): string {
  return buildDeliveryClaimMarker();
}

export function buildDeliveryClaimPredicate(deliveryKey: string): SQL {
  const staleBefore = Date.now() - DELIVERY_LEASE_MS;
  return sql`(
    (${taskRuns.result} -> ${deliveryKey}) is null
    or (
      case
        when (${taskRuns.result} ->> ${deliveryKey}) like 'delivering:%'
          and split_part(${taskRuns.result} ->> ${deliveryKey}, ':', 2) ~ '^[0-9]+$'
        then (split_part(${taskRuns.result} ->> ${deliveryKey}, ':', 2))::bigint
        else null
      end
    ) < ${staleBefore}
  )`;
}

export function buildFastAgentDeliveryClaimPredicate(deliveryKey: string): SQL {
  return buildDeliveryClaimPredicate(deliveryKey);
}
