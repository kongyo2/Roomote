export {
  AUTO_RESOLVE_CONFLICTS_LABEL,
  DEFAULT_CONFLICT_SCAN_LOOKBACK_DAYS,
  DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS,
  MERGEABILITY_MAX_ATTEMPTS,
} from '@roomote/types';

export const CONFLICT_LOCK_PREFIX = 'conflict-resolution:lock:';

export const CONFLICT_LOCK_TTL_SECONDS = 15 * 60;

export const LOG_PREFIX = '[conflictResolution]';
