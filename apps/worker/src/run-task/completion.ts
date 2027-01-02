import { resolveKeepaliveMs, type TaskPayloadKind } from '@roomote/types';

export function getDefaultKeepaliveMs(options: {
  taskType?: TaskPayloadKind | null;
  appEnv?: 'development' | 'preview' | 'production' | 'test' | null;
  defaultKeepaliveMs: number;
  delegatedKeepaliveMs: number;
  sandboxTimeoutMs: number;
}): number {
  return resolveKeepaliveMs(options);
}
