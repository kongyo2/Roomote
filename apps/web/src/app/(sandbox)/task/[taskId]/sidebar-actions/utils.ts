import { TaskPayloadKind } from '@roomote/types';

import type { TaskRunDetail } from '@/lib/server/task-runs';

import type { ArtifactGroup } from './types';
import { isMarkdownArtifact, isTabularArtifact } from '@/lib/artifact-types';

const TASK_TOOLS_HIDDEN_PAYLOAD_KINDS: ReadonlySet<string> = new Set<string>([
  TaskPayloadKind.GithubPrReview,
  TaskPayloadKind.GithubPrReviewSync,
]);

export function shouldShowTaskToolsActions(
  taskRunPayloadKind: string | null | undefined,
): boolean {
  return (
    !!taskRunPayloadKind &&
    !TASK_TOOLS_HIDDEN_PAYLOAD_KINDS.has(taskRunPayloadKind)
  );
}

export function isTaskRunAsleep(
  taskRun: TaskRunDetail | null | undefined,
): boolean {
  if (!taskRun) return false;

  const isGoingToSleep =
    (!!taskRun.sleepRequestedAt || !!taskRun.snapshotRequestedAt) &&
    !taskRun.snapshotCreatedAt &&
    !taskRun.snapshotFailedAt;

  return isGoingToSleep || !!taskRun.snapshotId;
}

export function isTaskRunSnapshotting(
  taskRun: TaskRunDetail | null | undefined,
): boolean {
  return (
    !!taskRun?.snapshotRequestedAt &&
    !taskRun.snapshotCreatedAt &&
    !taskRun.snapshotFailedAt
  );
}

function groupArtifactsByPath<
  T extends { path: string; version: number; createdAt: Date | string },
>(artifacts: T[]): ArtifactGroup<T>[] {
  const groupMap = new Map<string, T[]>();

  for (const artifact of artifacts) {
    const existing = groupMap.get(artifact.path) || [];
    existing.push(artifact);
    groupMap.set(artifact.path, existing);
  }

  const groups: ArtifactGroup<T>[] = [];

  for (const [path, versions] of groupMap) {
    versions.sort((a, b) => b.version - a.version);
    const [latest, ...olderVersions] = versions;

    if (latest) {
      groups.push({ path, latest, olderVersions });
    }
  }

  groups.sort(
    (a, b) =>
      new Date(b.latest.createdAt).getTime() -
      new Date(a.latest.createdAt).getTime(),
  );

  return groups;
}

export function getArtifactGalleryGroups<
  T extends {
    path: string;
    version: number;
    createdAt: Date | string;
    contentType: string;
  },
>(artifacts: T[]) {
  const groups = groupArtifactsByPath(artifacts);
  const screenshots = groups.filter((group) =>
    group.latest.contentType.startsWith('image/'),
  );
  const videos = groups.filter((group) =>
    group.latest.contentType.startsWith('video/'),
  );
  const files = groups.filter(
    (group) =>
      !group.latest.contentType.startsWith('image/') &&
      !group.latest.contentType.startsWith('video/'),
  );
  const previews = files.filter(
    (group) =>
      isMarkdownArtifact(group.latest.contentType, group.latest.path) ||
      isTabularArtifact(group.latest.contentType, group.latest.path),
  );
  const otherFiles = files.filter((group) => !previews.includes(group));

  return {
    groups,
    screenshots,
    videos,
    files,
    previews,
    otherFiles,
    ordered: [...screenshots, ...videos, ...previews, ...otherFiles],
  };
}
