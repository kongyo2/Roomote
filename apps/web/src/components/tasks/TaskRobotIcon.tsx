'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';

import {
  getTaskRobotIconPath,
  resolveTaskRobotIconId,
} from '@/lib/task-robot-icons';
import { Avatar } from '@/components/system';
import { cn } from '@/lib/utils';

type TaskRobotIconContextValue = {
  sessionId?: string | null;
  orderedTaskIds: readonly string[];
  currentTaskId?: string;
  onOpenTask?: (taskId: string) => void;
};

// The sizes of Avatar, for the animated picture that Avatar cannot hold.
const LIVE_SIZES = {
  xs: 'size-5',
  sm: 'size-6',
  md: 'size-8',
} as const;

const TaskRobotIconContext = createContext<TaskRobotIconContextValue | null>(
  null,
);

export function TaskRobotIconProvider({
  sessionId,
  orderedTaskIds,
  onOpenTask,
  currentTaskId,
  children,
}: TaskRobotIconContextValue & { children: ReactNode }) {
  const value = useMemo(
    () => ({ sessionId, orderedTaskIds, onOpenTask, currentTaskId }),
    [onOpenTask, orderedTaskIds, sessionId, currentTaskId],
  );

  return (
    <TaskRobotIconContext.Provider value={value}>
      {children}
    </TaskRobotIconContext.Provider>
  );
}

export function useTaskRobotIconContext() {
  return useContext(TaskRobotIconContext);
}

export function TaskRobotIcon({
  taskId,
  sessionId,
  orderedTaskIds,
  size = 'xs',
  live = false,
}: {
  taskId?: string | null;
  sessionId?: string | null;
  orderedTaskIds?: readonly string[];
  size?: 'xs' | 'sm' | 'md';
  /** Animates the character. Set it only while the task's run is active. */
  live?: boolean;
}) {
  const context = useTaskRobotIconContext();
  const iconId = taskId
    ? resolveTaskRobotIconId({
        taskId,
        sessionId: sessionId ?? context?.sessionId,
        orderedTaskIds: orderedTaskIds ?? context?.orderedTaskIds,
      })
    : 'robot-001';

  if (live) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'block shrink-0 overflow-clip rounded-[30%]',
          LIVE_SIZES[size],
        )}
        data-task-robot-icon={iconId}
      >
        <picture>
          {/* An animated image cannot be paused, so it is not loaded here. */}
          <source
            media="(prefers-reduced-motion: reduce)"
            srcSet={getTaskRobotIconPath(iconId)}
          />
          <img
            src={`/task-robots/animated/${iconId}.webp`}
            alt=""
            className="size-full object-cover"
            decoding="async"
          />
        </picture>
      </span>
    );
  }

  return (
    <Avatar
      imageUrl={getTaskRobotIconPath(iconId)}
      size={size}
      className="rounded-[30%] border-0"
      alt=""
      data-task-robot-icon={iconId}
    />
  );
}
