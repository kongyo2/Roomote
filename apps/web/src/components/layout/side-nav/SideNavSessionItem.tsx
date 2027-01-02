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

function getSessionStatus(session: SideNavSessionItemProps['session']) {
  if (session.cachedStatus === 'blocked') {
    return {
      label: 'Blocked',
      icon: <OctagonAlert className="size-4 text-destructive" />,
    };
  }
  if (session.cachedStatus === 'needs_input') {
    return {
      label: 'Needs input',
      icon: <MessageCircleQuestionMark className="size-4 text-warning" />,
    };
  }
  if (session.unread) {
    return {
      label: 'Unread',
      icon: <span className="size-2 rounded-full bg-primary" />,
    };
  }
  if (session.cachedStatus === 'active') {
    return {
      label: 'Running',
      icon: <LoaderCircle className="size-4 animate-spin text-info" />,
    };
  }
  return null;
}

export function SideNavSessionItem({
  session,
  isActive,
}: SideNavSessionItemProps) {
  const navigationState = useSessionNavigationState();
  const status = getSessionStatus(session);

  return (
    <Link
      href={`/sessions/${session.id}`}
      // The label replaces the content, so it has to name the status too.
      aria-label={status ? `${session.title}, ${status.label}` : session.title}
      aria-current={isActive ? 'page' : undefined}
      onNavigate={() => {
        if (!isActive) navigationState?.prepareSessionSwitch(session.id);
      }}
      className={cn(
        'ph-no-capture flex focus-inset min-h-10 w-full items-center gap-2 rounded-xl px-2 transition-all',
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
      {status ? (
        <span
          role="img"
          aria-label={status.label}
          title={status.label}
          className="flex size-4 shrink-0 items-center justify-center"
        >
          {status.icon}
        </span>
      ) : null}
    </Link>
  );
}
