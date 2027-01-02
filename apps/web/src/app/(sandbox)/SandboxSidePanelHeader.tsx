'use client';

import type { ReactNode } from 'react';
import { useMediaQuery } from 'usehooks-ts';

import { ArrowLeft, BasicTooltip, Button, X } from '@/components/system';

import { useSandboxLayout } from './use-sandbox-layout';

interface SandboxSidePanelHeaderProps {
  title?: string;
  onClose: () => void;
  closeLabel?: string;
  actions?: ReactNode;
  titleAdornment?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
}

export function SandboxSidePanelHeader({
  title,
  onClose,
  closeLabel = 'Close panel',
  actions,
  titleAdornment,
  onBack,
  backLabel = 'Back to list',
}: SandboxSidePanelHeaderProps) {
  const { isSidebarVisible } = useSandboxLayout();
  const isMdOrLarger = useMediaQuery('(min-width: 768px)', {
    initializeWithValue: false,
  });
  const showCloseButton = isMdOrLarger || !isSidebarVisible;

  return (
    <div className="flex min-h-16.75 min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 pt-3 pb-2.5">
      {/* The box clips long titles; its padding leaves room for focus outlines
          and for triggers that are shifted 8px to the left. */}
      <div className="-my-1 -mr-1 -ml-3 flex min-w-0 flex-1 items-center gap-2 overflow-hidden py-1 pr-1 pl-3">
        {onBack ? (
          <BasicTooltip content={backLabel}>
            <Button
              variant="ghost"
              size="icon"
              className="size-5 shrink-0 hover:scale-120 hover:text-accent-foreground"
              aria-label={backLabel}
              onClick={onBack}
            >
              <ArrowLeft className="size-3.5" />
            </Button>
          </BasicTooltip>
        ) : null}
        {title ? (
          <div className="min-w-0 flex-1 overflow-hidden">
            <h2
              className="cursor-default truncate text-sm font-medium whitespace-nowrap"
              title={title}
            >
              {title}
            </h2>
          </div>
        ) : null}
        {titleAdornment ? (
          <div className={title ? 'min-w-0 shrink' : 'min-w-0 flex-1'}>
            {titleAdornment}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        {showCloseButton ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
