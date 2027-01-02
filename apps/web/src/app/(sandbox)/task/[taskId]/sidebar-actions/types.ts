import type { TaskRunDetail } from '@/lib/server/task-runs';

export interface SidebarActionBaseProps {
  taskId: string;
  taskRun: TaskRunDetail | null | undefined;
}

export interface OverflowMenuProps extends SidebarActionBaseProps {
  disabled?: boolean;
  onDeleteSuccess?: () => void;
}

export interface GroupableArtifact {
  path: string;
  version: number;
  createdAt: Date | string;
}

export interface ArtifactGroup<
  T extends GroupableArtifact = GroupableArtifact,
> {
  path: string;
  latest: T;
  olderVersions: T[];
}
