'use client';

import { useState, type SyntheticEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  getSessionStatusLabel,
  SESSION_MANUAL_STATUSES,
  type SessionManualStatus,
  type SessionStatus,
} from '@roomote/types';

import { useTRPC } from '@/trpc/client';
import { SideNavItem } from '@/components/layout/side-nav/SideNavItem';
import { useSessionStatusMutation } from '@/components/sessions/use-session-status-mutation';
import {
  Activity,
  Archive,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  MoreVertical,
  Square,
  Trash2,
} from '@/components/system';

export const SESSION_DELETION_DESCRIPTION =
  'This first stops the active response and tasks, then permanently deletes the session, its associated tasks and artifacts, and Brain memories saved directly from them. It does not remove independently collected Slack or pull request content, broader summaries, or every reference elsewhere. This action cannot be undone.';

/** Why a session was left in place, or undefined when the cause is unknown. */
export function getSessionDeletionFailureCause(
  reason: string | undefined,
): string | undefined {
  switch (reason) {
    case 'session_busy':
      return "The session's response could not be stopped.";
    case 'stop_failed':
      return 'An active task could not be stopped.';
    case 'artifact_uploads_pending':
      return 'Artifact uploads are still finishing.';
    default:
      return undefined;
  }
}

/**
 * The layouts route an unfinished setup to its session, so they have to know
 * when that session may be gone.
 */
export function refreshSetupStatusAfterDeletion(
  queryClient: QueryClient,
  trpc: ReturnType<typeof useTRPC>,
) {
  return Promise.all(
    [trpc.setup.sessionStatus.queryKey(), trpc.setupNew.status.queryKey()].map(
      (queryKey) => queryClient.invalidateQueries({ queryKey }),
    ),
  );
}

export function SessionActions({
  sessionId,
  listRow = false,
  status,
}: {
  sessionId: string;
  listRow?: boolean;
  status?: SessionStatus | SessionManualStatus | null;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const currentStatus = status ?? 'ready';
  const stopTasks = useMutation(
    trpc.sessions.stopTasks.mutationOptions({
      onSuccess: (result) => {
        if (result.success) {
          toast.success(
            result.stoppedCount === 0
              ? 'No active tasks to stop.'
              : result.stoppedCount === 1
                ? 'Stopped 1 task.'
                : `Stopped ${result.stoppedCount} tasks.`,
          );
          router.refresh();
        } else {
          toast.error('Some active tasks could not be stopped. Try again.');
        }
      },
      onError: () => toast.error('Failed to stop tasks.'),
    }),
  );
  const archiveSession = useMutation(
    trpc.sessions.archive.mutationOptions({
      onSuccess: (result) => {
        if (!result) {
          toast.error('Failed to archive session.');
          return;
        }
        toast.success('Session archived.');
        if (!listRow) router.push('/sessions');
        router.refresh();
      },
      onError: (error) =>
        toast.error(error.message || 'Failed to archive session.'),
    }),
  );
  const deleteSession = useMutation(
    trpc.sessions.delete.mutationOptions({
      onSuccess: async (result) => {
        if (result.deleted) {
          toast.success('Session deleted.');
          setOpen(false);
          await refreshSetupStatusAfterDeletion(queryClient, trpc);
          if (!listRow) {
            // Deleting the setup session leads back to the choice of how to
            // continue setup.
            const setup = queryClient.getQueryData(
              trpc.setup.sessionStatus.queryKey(),
            );
            router.push(setup?.mode === 'choice' ? '/setup' : '/');
          }
          router.refresh();
          return;
        }

        const cause = getSessionDeletionFailureCause(result.reason);
        toast.error(
          cause ? `${cause} Try again shortly.` : 'Failed to delete session.',
        );
      },
      onError: () => toast.error('Failed to delete session.'),
    }),
  );
  const setStatus = useSessionStatusMutation();
  const isPending =
    stopTasks.isPending ||
    archiveSession.isPending ||
    deleteSession.isPending ||
    setStatus.isPending;
  const stopPropagation = (event: SyntheticEvent) => {
    if (!listRow) return;
    event.stopPropagation();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {listRow ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label="More session actions"
              className="relative z-20 shrink-0"
              onPointerDown={stopPropagation}
              onClick={stopPropagation}
              disabled={isPending}
            >
              <MoreVertical />
            </Button>
          ) : (
            <SideNavItem
              side="right"
              label="More actions"
              tooltip="More actions"
            >
              <MoreVertical className="size-5" />
            </SideNavItem>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="left">
          <DropdownMenuItem
            onClick={() => stopTasks.mutate({ sessionId })}
            disabled={isPending}
            className="flex cursor-pointer items-center gap-2"
          >
            <Square className="size-4" />
            Stop all tasks
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="flex cursor-pointer items-center gap-2">
              <Activity className="size-4" />
              Mark session as...
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={currentStatus}
                onValueChange={(value) => {
                  if (value === currentStatus) return;
                  setStatus.mutate({
                    sessionId,
                    status: value as SessionManualStatus,
                  });
                }}
              >
                {SESSION_MANUAL_STATUSES.map((nextStatus) => (
                  <DropdownMenuRadioItem
                    key={nextStatus}
                    value={nextStatus}
                    disabled={isPending || nextStatus === currentStatus}
                    className="capitalize"
                  >
                    {getSessionStatusLabel(nextStatus)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem
            onClick={() => archiveSession.mutate({ sessionId })}
            disabled={isPending}
            className="flex cursor-pointer items-center gap-2"
          >
            <Archive className="size-4" />
            Archive session
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setOpen(true)}
            className="flex cursor-pointer items-center gap-2"
          >
            <Trash2 className="size-4" />
            Delete session
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this session?</DialogTitle>
            <DialogDescription>
              {SESSION_DELETION_DESCRIPTION}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteSession.mutate({ sessionId })}
              disabled={deleteSession.isPending}
            >
              {deleteSession.isPending ? 'Deleting...' : 'Delete session'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
