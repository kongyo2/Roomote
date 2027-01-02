import Link from 'next/link';

import {
  LoaderCircle,
  MessageCircleQuestionMark,
  OctagonAlert,
} from '@/components/system';
import { useSessionNavigationState } from '@/hooks/useSessionNavigationState';
import { cn } from '@/lib/utils';

type SideNavSessionItemProps = {
  session: {
    id: string;
    title: string;
    cachedStatus?: string | null;
    unread?: boolean;
  };
  isActive: boolean;
};

const ATTENTION_LABEL = 'Needs attention';

function SessionStatusIcon({
  session,
}: Pick<SideNavSessionItemProps, 'session'>) {
  const status =
    session.cachedStatus === 'blocked'
      ? {
          label: ATTENTION_LABEL,
          icon: <OctagonAlert className="size-4 text-destructive" />,
        }
      : session.cachedStatus === 'needs_input'
        ? {
            label: ATTENTION_LABEL,
            icon: <MessageCircleQuestionMark className="size-4 text-warning" />,
          }
        : session.unread
          ? {
              label: ATTENTION_LABEL,
              icon: <span className="size-2 rounded-full bg-primary" />,
            }
          : session.cachedStatus === 'active'
            ? {
                label: 'Running',
                icon: (
                  <LoaderCircle className="size-4 animate-spin text-info" />
                ),
              }
            : null;

  if (!status) return null;

  return (
    <span
      role="img"
      aria-label={status.label}
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {status.icon}
    </span>
  );
}

export function SideNavSessionItem({
  session,
  isActive,
}: SideNavSessionItemProps) {
  const navigationState = useSessionNavigationState();

  return (
    <Link
      href={`/sessions/${session.id}`}
      aria-label={session.title}
      aria-current={isActive ? 'page' : undefined}
      onNavigate={() => {
        if (!isActive) navigationState?.prepareSessionSwitch(session.id);
      }}
      className={cn(
        'ph-no-capture flex focus-inset min-h-10 w-full items-center gap-2 rounded-lg px-2 transition-all',
        isActive
          ? 'selected-nav font-semibold'
          : 'font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground',
      )}
    >
      <span
        title={session.title}
        className="min-w-0 flex-1 line-clamp-1 text-sm leading-5 wrap-break-word"
      >
        {session.title}
      </span>
      <SessionStatusIcon session={session} />
    </Link>
  );
}
