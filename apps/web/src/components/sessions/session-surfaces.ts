import type { TaskSurface } from '@roomote/types';

import { getTaskSurfaceLabel } from '@/lib/task-surface-label';

type SessionSurfaceBrandIcon =
  | 'linear'
  | 'github'
  | 'gitlab'
  | 'gitea'
  | 'bitbucket'
  | 'ado'
  | 'discord'
  | 'slack'
  | 'teams'
  | 'telegram';

type SurfaceDescriptor = {
  label: string;
  brandIcon?: SessionSurfaceBrandIcon;
};

const surface = (
  value: TaskSurface,
  brandIcon?: SessionSurfaceBrandIcon,
): SurfaceDescriptor => ({
  label: getTaskSurfaceLabel(value) ?? value,
  brandIcon,
});

const SESSION_SURFACES: Record<string, SurfaceDescriptor> = {
  web: surface('web'),
  api: surface('api'),
  slack: surface('slack', 'slack'),
  teams: surface('teams', 'teams'),
  telegram: surface('telegram', 'telegram'),
  discord: surface('discord', 'discord'),
  agentmail: surface('agentmail'),
  linear: surface('linear', 'linear'),
  github: surface('github', 'github'),
  gitlab: surface('gitlab', 'gitlab'),
  gitea: surface('gitea', 'gitea'),
  ado: surface('ado', 'ado'),
  bitbucket: surface('bitbucket', 'bitbucket'),
  system: { label: 'System' },
  automation: { label: 'Automation' },
};

export function getSessionSurfaceLabel(surface: string): string {
  return SESSION_SURFACES[surface]?.label ?? surface;
}

export function getSessionSurfaceBrandIcon(
  surface: string,
): SessionSurfaceBrandIcon | undefined {
  return SESSION_SURFACES[surface]?.brandIcon;
}
