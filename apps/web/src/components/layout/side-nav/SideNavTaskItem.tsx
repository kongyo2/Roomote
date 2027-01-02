import { useState } from 'react';
import Link from 'next/link';

import {
  isActivelyRunningTask,
  isBootingRunStatus,
  type RunStatus,
} from '@roomote/types';

import {
  PullRequestBadge,
  TaskStatusIndicator,
  WorkspaceBadge,
} from '@/components/sandbox';
import {
  Button,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  MessageSquareText,
  Pin,
  Spinner,
} from '@/components/system';
import { cn } from '@/lib/utils';

type SideNavQuickAccessTask = {
  id: string;
  title: string | null;
  taskRun: {
    status: RunStatus;
    taskPhase: string | null;
    prRepo?: string | null;
    prNumber?: number | null;
    payload?: {
      environmentId?: string | null;
      repo?: string | null;
    } | null;
  };
};

type SideNavTaskItemProps = {
  task: SideNavQuickAccessTask;
  liveStatus?: {
    phase: string | null;
    lastErrorMessage: string | undefined;
  } | null;
  isActive: boolean;
  isPinned: boolean;
  isPinPending: boolean;
  onTogglePin: (nextPinned: boolean) => void;
  expanded?: boolean;
};

function getMissingEnvironmentLabel(environmentId: string): string {
  return `Environment ${environmentId.slice(0, 8)}`;
}

export const SideNavTaskItem = ({
  task,
  liveStatus,
  isActive,
  isPinned,
  isPinPending,
  onTogglePin,
  expanded = false,
}: SideNavTaskItemProps) => {
  const [isExpandedRowActionVisible, setIsExpandedRowActionVisible] =
    useState(false);
  const environmentId = task.taskRun?.payload?.environmentId ?? undefined;
  const environmentFallbackLabel = environmentId
    ? getMissingEnvironmentLabel(environmentId)
    : undefined;
  const taskTitle = task.title ?? 'Untitled task';
  const hasLiveStatus =
    liveStatus?.phase != null || Boolean(liveStatus?.lastErrorMessage);
  const isTaskStartingUp =
    !hasLiveStatus && isBootingRunStatus(task.taskRun.status);
  const taskPhase = hasLiveStatus
    ? (liveStatus?.phase ?? null)
    : task.taskRun.taskPhase;
  const taskStatus = hasLiveStatus ? undefined : task.taskRun.status;
  const showsExpandedSpinner = hasLiveStatus
    ? taskPhase === 'running'
    : isActivelyRunningTask(task.taskRun.status, taskPhase);

  if (expanded) {
    return (
      <HoverCard openDelay={120} closeDelay={180}>
        <HoverCardTrigger asChild>
          <div
            className="ph-no-capture group/task relative w-full"
            onPointerOver={() => setIsExpandedRowActionVisible(true)}
            onPointerOut={(event) => {
              const nextTarget = event.relatedTarget as Node | null;

              if (!event.currentTarget.contains(nextTarget)) {
                setIsExpandedRowActionVisible(false);
              }
            }}
            onFocus={() => setIsExpandedRowActionVisible(true)}
            onBlur={(event) => {
              const nextTarget = event.relatedTarget as Node | null;

              if (!event.currentTarget.contains(nextTarget)) {
                setIsExpandedRowActionVisible(false);
              }
            }}
          >
            <Link
              href={`/task/${task.id}`}
              aria-label={taskTitle}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'flex focus-inset min-h-10 w-full items-center rounded-xl transition-all',
                showsExpandedSpinner && 'gap-2',
                isActive
                  ? 'selected-nav px-2 font-semibold'
                  : 'px-2 font-medium text-muted-foreground group-hover/task:bg-sidebar-accent group-hover/task:text-foreground',
              )}
            >
              {showsExpandedSpinner ? <Spinner className="text-info" /> : null}
              <span className="min-w-0 flex-1 line-clamp-1 text-sm leading-5 wrap-break-word">
                {taskTitle}
              </span>
            </Link>

            <div
              data-task-pin-overlay
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center rounded-r-xl pr-1 pl-8 opacity-0 transition-opacity duration-150',
                isExpandedRowActionVisible && 'opacity-100',
                isActive
                  ? 'bg-gradient-to-l from-sidebar-primary via-sidebar-primary/95 to-transparent'
                  : 'bg-gradient-to-l from-sidebar via-sidebar/95 to-transparent group-hover/task:from-sidebar-accent group-hover/task:via-sidebar-accent/95',
              )}
            >
              <span className="size-7" />
            </div>

            <Button
              data-task-pin
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                'pointer-events-none absolute top-1/2 right-2 z-20 flex size-7 -translate-y-1/2 items-center justify-center rounded-full opacity-0 transition-opacity duration-150 focus-visible:!pointer-events-auto focus-visible:!opacity-100',
                isExpandedRowActionVisible && 'pointer-events-auto opacity-100',
                isActive
                  ? 'bg-sidebar-primary text-foreground hover:bg-accent'
                  : 'text-muted-foreground',
                isExpandedRowActionVisible && !isActive && 'text-foreground',
                isPinned && 'text-primary',
              )}
              aria-label={isPinned ? 'Unpin task' : 'Pin task'}
              aria-pressed={isPinned}
              disabled={isPinPending}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onTogglePin(!isPinned);
              }}
            >
              <Pin className="size-3.5" />
            </Button>
          </div>
        </HoverCardTrigger>

        <HoverCardContent
          side="right"
          align="start"
          sideOffset={8}
          className="ph-no-capture -ml-1 w-fit max-w-md rounded-xl p-3"
        >
          <div className="space-y-2">
            <p className="text-sm font-medium wrap-break-word line-clamp-4">
              {taskTitle}
            </p>

            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {environmentId ? (
                <WorkspaceBadge
                  environmentId={environmentId}
                  fallbackLabel={environmentFallbackLabel}
                  className="max-w-full text-xs"
                  iconClassName="size-3.5 text-muted-foreground"
                />
              ) : null}

              {task.taskRun?.prRepo && task.taskRun?.prNumber ? (
                <PullRequestBadge
                  repo={task.taskRun.prRepo}
                  prNumber={task.taskRun.prNumber}
                  className="max-w-40"
                  iconClassName="size-3.5 text-muted-foreground"
                />
              ) : null}
            </div>
          </div>
        </HoverCardContent>
      </HoverCard>
    );
  }

  return (
    <HoverCard openDelay={120} closeDelay={180}>
      <HoverCardTrigger asChild>
        <Link
          href={`/task/${task.id}`}
          aria-label={taskTitle}
          aria-current={isActive ? 'page' : undefined}
          className={cn(
            'ph-no-capture group relative flex size-11 items-center justify-center',
            isActive
              ? 'text-sidebar-primary-foreground'
              : 'text-muted-foreground',
          )}
        >
          <span
            className={cn(
              'relative flex size-10 items-center justify-center rounded-xl transition-all group-hover:scale-110',
              isActive
                ? 'selected-nav'
                : 'text-muted-foreground group-hover:bg-sidebar-accent group-hover:text-foreground',
            )}
          >
            {isTaskStartingUp ? (
              <Spinner className="size-4 animate-spin" />
            ) : (
              <MessageSquareText className="size-4" />
            )}
            {!isTaskStartingUp && (
              <TaskStatusIndicator
                compact
                status={taskStatus}
                phase={taskPhase}
                lastErrorMessage={
                  hasLiveStatus ? liveStatus?.lastErrorMessage : undefined
                }
                className={cn(
                  'pointer-events-none absolute right-1 bottom-1 z-10',
                  isActive
                    ? 'bg-sidebar-primary ring-sidebar-primary'
                    : 'bg-sidebar ring-sidebar',
                )}
              />
            )}
          </span>
        </Link>
      </HoverCardTrigger>

      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        className="ph-no-capture -ml-1 w-80 rounded-xl p-3"
      >
        <div className="flex items-start gap-2">
          <Button
            variant="ghost"
            size="icon"
            className={cn('mt-0.5 size-7 shrink-0', isPinned && 'text-primary')}
            aria-label={isPinned ? 'Unpin task' : 'Pin task'}
            aria-pressed={isPinned}
            disabled={isPinPending}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onTogglePin(!isPinned);
            }}
          >
            <Pin className="-translate-y-1 size-3 rotate-45" />
          </Button>

          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-sm font-medium">{taskTitle}</p>

            {environmentId ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <WorkspaceBadge
                  environmentId={environmentId}
                  fallbackLabel={environmentFallbackLabel}
                  className="max-w-full text-xs"
                  iconClassName="size-3.5 text-muted-foreground"
                />
              </div>
            ) : null}

            {task.taskRun?.prRepo && task.taskRun?.prNumber ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <PullRequestBadge
                  repo={task.taskRun.prRepo}
                  prNumber={task.taskRun.prNumber}
                  className="text-xs! w-full!"
                  iconClassName="size-3.5 text-muted-foreground"
                />
              </div>
            ) : null}
          </div>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
};
