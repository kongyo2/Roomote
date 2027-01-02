import { getSessionStatusLabel, type SessionStatus } from '@roomote/types';

import {
  Badge,
  CircleCheck,
  LoaderCircle,
  type LucideIcon,
  MessageCircleQuestionMark,
  OctagonAlert,
} from '@/components/system';

const STATUS_PRESENTATION: Record<
  SessionStatus,
  {
    variant: 'info' | 'warning' | 'destructive' | 'success';
    Icon: LucideIcon;
    iconClassName?: string;
  }
> = {
  active: {
    variant: 'info',
    Icon: LoaderCircle,
    iconClassName: 'animate-spin',
  },
  needs_input: { variant: 'warning', Icon: MessageCircleQuestionMark },
  blocked: { variant: 'destructive', Icon: OctagonAlert },
  ready: { variant: 'success', Icon: CircleCheck },
};

export function SessionStatusBadge({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const presentation = STATUS_PRESENTATION[status as SessionStatus];

  return (
    <Badge variant={presentation?.variant ?? 'secondary'} className={className}>
      {presentation ? (
        <presentation.Icon className={presentation.iconClassName} />
      ) : null}
      {getSessionStatusLabel(status)}
    </Badge>
  );
}
