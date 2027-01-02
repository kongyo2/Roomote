'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import {
  ArrowRight,
  Button,
  CircleAlert,
  Info,
  OctagonAlert,
  TriangleAlert,
  X,
} from '@/components/system';
import { cn } from '@/lib/utils';
import { useTRPC } from '@/trpc/client';

const DISMISSED_INCIDENTS_KEY = 'roomote-statuspage-dismissed-incidents';

function getDismissedIncidentId(): string | null {
  try {
    return localStorage.getItem(DISMISSED_INCIDENTS_KEY);
  } catch {
    return null;
  }
}

const impactPresentation = {
  critical: {
    className: 'bg-destructive text-destructive-foreground',
    Icon: OctagonAlert,
  },
  major: {
    className: 'bg-warning text-warning-foreground',
    Icon: TriangleAlert,
  },
  minor: { className: 'bg-warning text-warning-foreground', Icon: CircleAlert },
  none: { className: 'bg-info text-info-foreground', Icon: Info },
} as const;

export function StatusBanner() {
  const trpc = useTRPC();
  const { data: incident } = useQuery({
    ...trpc.statuspage.incident.queryOptions(),
    refetchInterval: 5 * 60 * 1000,
  });
  const [dismissedIncidentId, setDismissedIncidentId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setDismissedIncidentId(getDismissedIncidentId());
  }, []);

  const visible = incident && incident.id !== dismissedIncidentId;

  useEffect(() => {
    if (visible) {
      document.documentElement.setAttribute(
        'data-status-banner-visible',
        'true',
      );
    } else {
      document.documentElement.removeAttribute('data-status-banner-visible');
    }
    return () =>
      document.documentElement.removeAttribute('data-status-banner-visible');
  }, [visible]);

  if (!visible) return null;

  const { Icon, className } = impactPresentation[incident.impact];
  const detailsUrl = incident.shortlink ?? incident.url;

  return (
    <div
      className="bg-sidebar h-(--status-banner-height) px-2"
      role="alert"
      aria-live="polite"
    >
      <div
        className={cn(
          'flex h-full items-center gap-2 rounded-b-3xl px-6 text-sm cursor-default [--focus-ring:currentColor]',
          className,
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="sr-only">
          {incident.impact === 'none'
            ? 'Informational incident'
            : `${incident.impact} incident`}
        </span>
        <strong className="shrink-0 capitalize">{incident.status}</strong>
        <span className="truncate">{incident.name}</span>
        {detailsUrl ? (
          <a
            className="flex shrink-0 items-center gap-0.5 rounded-sm underline"
            href={detailsUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Details <ArrowRight aria-hidden="true" className="size-3" />
          </a>
        ) : null}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="hover:bg-current/15 hover:text-current ml-auto"
          aria-label="Dismiss notification"
          onClick={() => {
            localStorage.setItem(DISMISSED_INCIDENTS_KEY, incident.id);
            setDismissedIncidentId(incident.id);
          }}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </div>
  );
}
