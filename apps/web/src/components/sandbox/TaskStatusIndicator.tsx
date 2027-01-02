'use client';

import {
  RunStatus,
  isBootingRunStatus,
  TASK_PHASES,
  type RunStatus as RunStatusType,
  type TaskPhase,
} from '@roomote/types';

import {
  BasicTooltip,
  CircleCheck,
  CircleSlash,
  CircleStop,
  CircleX,
  Hourglass,
  LoaderCircle,
  type LucideIcon,
  MessageCircleQuestionMark,
  OctagonAlert,
} from '@/components/system';
import { cn } from '@/lib/utils';

const phaseConfig: Record<
  TaskPhase,
  { label: string; color: string; Icon: LucideIcon }
> = {
  idle: { label: 'Idle', color: 'text-muted-foreground', Icon: CircleSlash },
  waiting_for_sandbox_provider: {
    label: 'Waiting for sandbox provider',
    color: 'text-muted-foreground',
    Icon: Hourglass,
  },
  waiting_for_prompt: {
    label: 'Ready',
    color: 'text-success',
    Icon: CircleCheck,
  },
  waiting_for_user_input: {
    label: 'Needs input',
    color: 'text-warning',
    Icon: MessageCircleQuestionMark,
  },
  running: { label: 'Working', color: 'text-info', Icon: LoaderCircle },
  stopped: {
    label: 'Stopped',
    color: 'text-muted-foreground',
    Icon: CircleStop,
  },
  shutting_down: {
    label: 'Terminating',
    color: 'text-destructive',
    Icon: CircleX,
  },
};

function toTaskPhase(phase?: string | null): TaskPhase | null {
  if (phase && (TASK_PHASES as readonly string[]).includes(phase)) {
    return phase as TaskPhase;
  }
  return null;
}

function resolveTaskPhase({
  phase,
  status,
}: {
  phase?: string | null;
  status?: RunStatusType | null;
}): TaskPhase | null {
  const phaseStatus = toTaskPhase(phase);

  if (phaseStatus) {
    return phaseStatus;
  }

  if (!status) {
    return null;
  }

  if (status === RunStatus.Failed || status === RunStatus.Canceled) {
    return 'shutting_down';
  }

  if (isBootingRunStatus(status) || status === RunStatus.Running) {
    return 'running';
  }

  if (status === RunStatus.Idle) {
    return 'idle';
  }

  return 'idle';
}

/** True while a run is working, not while it waits, has failed or has ended. */
export function isTaskWorking({
  phase,
  status,
  lastErrorMessage,
}: {
  phase?: string | null;
  status?: RunStatusType | null;
  lastErrorMessage?: string | null;
}): boolean {
  return !lastErrorMessage && resolveTaskPhase({ phase, status }) === 'running';
}

type TaskStatusIndicatorProps = {
  phase?: string | null;
  status?: RunStatusType | null;
  lastErrorMessage?: string | null;
  compact?: boolean;
  className?: string;
  labelClassName?: string;
};

export function TaskStatusIndicator({
  phase,
  status,
  lastErrorMessage,
  compact = false,
  className,
  labelClassName,
}: TaskStatusIndicatorProps) {
  const resolvedPhaseStatus = resolveTaskPhase({ phase, status });

  if (!resolvedPhaseStatus) {
    return null;
  }

  const hasError = Boolean(lastErrorMessage);
  const { label, color, Icon } = phaseConfig[resolvedPhaseStatus];
  const statusLabel = hasError ? 'Error' : label;
  const statusColor = hasError ? 'text-destructive' : color;
  const StatusIcon = hasError ? OctagonAlert : Icon;
  const working = isTaskWorking({ phase, status, lastErrorMessage });
  const icon = (
    <StatusIcon
      aria-hidden="true"
      className={cn('size-3.5 shrink-0', working && 'animate-spin')}
      // Without its word, the open arc needs more weight than the full circles
      // of the other states. A class would lose to the unlayered .lucide rule.
      style={compact && working ? { strokeWidth: 2.5 } : undefined}
    />
  );

  if (compact) {
    return (
      <BasicTooltip
        content={
          hasError && lastErrorMessage
            ? `${statusLabel}: ${lastErrorMessage}`
            : statusLabel
        }
      >
        <span
          role="img"
          aria-label={statusLabel}
          className={cn(
            'inline-flex items-center rounded-full bg-card ring-2 ring-card',
            statusColor,
            className,
          )}
        >
          {icon}
        </span>
      </BasicTooltip>
    );
  }

  return (
    <span
      className={cn(
        'flex items-center cursor-default gap-1',
        statusColor,
        className,
      )}
    >
      {icon}
      {hasError && lastErrorMessage ? (
        <BasicTooltip content={lastErrorMessage}>
          <span className={cn('truncate max-w-64 text-xs', labelClassName)}>
            {statusLabel}
          </span>
        </BasicTooltip>
      ) : (
        <span
          className={cn(
            'text-xs sr-only @min-[430px]:not-sr-only',
            // The one long label gives way to the model name beside it.
            resolvedPhaseStatus === 'waiting_for_sandbox_provider' &&
              '@min-[430px]:max-w-20 @min-[430px]:truncate @min-[560px]:max-w-none',
            labelClassName,
          )}
          title={
            resolvedPhaseStatus === 'waiting_for_sandbox_provider'
              ? statusLabel
              : undefined
          }
        >
          {statusLabel}
        </span>
      )}
    </span>
  );
}
