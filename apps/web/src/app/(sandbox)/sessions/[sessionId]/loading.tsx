import { Skeleton } from '@/components/system';
import { WorkspaceHeader, WorkspaceSurface } from '@/components/layout';

import { SESSION_HEADER_CONTENT_CLASS_NAME } from './session-header-layout';

export default function LoadingSession() {
  return (
    <WorkspaceSurface
      role="status"
      aria-label="Loading session"
      // Holds the width of the action rail, which mobile keeps closed.
      sideActions={<div className="hidden w-11 shrink-0 md:block" />}
    >
      <WorkspaceHeader
        className="py-3.25"
        contentClassName={SESSION_HEADER_CONTENT_CLASS_NAME}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Skeleton className="h-5 w-64 max-w-full" />
          <Skeleton className="h-4 w-40 max-w-2/3" />
        </div>
      </WorkspaceHeader>
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-end gap-2 px-4 py-6">
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-2/5" />
      </div>
      <div className="composer-frame mx-auto mb-3 w-[calc(100%-1.5rem)] max-w-[58rem] shrink-0">
        <div className="mx-auto flex h-28 w-full max-w-4xl flex-col justify-between p-4">
          <Skeleton className="h-5 w-2/5" />
          <div className="flex items-center justify-between">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="size-8 rounded-full" />
          </div>
        </div>
      </div>
    </WorkspaceSurface>
  );
}
