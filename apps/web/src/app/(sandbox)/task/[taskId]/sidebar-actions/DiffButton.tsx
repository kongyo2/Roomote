'use client';

import { memo } from 'react';

import { SideNavItem } from '@/components/layout/side-nav/SideNavItem';
import { FileDiffIcon } from '@/components/system';

interface DiffButtonProps {
  active: boolean;
  onClick: () => void;
  changedFileCount: number;
  isLoading: boolean;
  disabled?: boolean;
}

function DiffButtonBase({
  active,
  onClick,
  changedFileCount,
  isLoading,
  disabled: disabledUntilReady = false,
}: DiffButtonProps) {
  const hasPendingChanges = changedFileCount > 0;
  const isDisabled =
    disabledUntilReady || (!active && !isLoading && !hasPendingChanges);

  return (
    <SideNavItem
      side="right"
      label="Inspect changes"
      tooltip={
        disabledUntilReady
          ? undefined
          : active
            ? 'Inspect changes'
            : isLoading
              ? 'Checking pending changes'
              : hasPendingChanges
                ? 'Inspect changes'
                : 'No pending changes'
      }
      onClick={onClick}
      disabled={isDisabled}
      active={active}
      icon={FileDiffIcon}
      badgeCount={changedFileCount}
    />
  );
}

export const DiffButton = memo(DiffButtonBase);
