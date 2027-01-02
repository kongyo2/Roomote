'use client';

import { type ReactNode } from 'react';

import { LazyViewportItem } from './LazyViewportItem';

const VIEWPORT_MARGIN = '4000px 0px';
const COLLAPSE_DELAY_MS = 300;

interface LazyMessageProps {
  children: ReactNode;

  anchorId?: string;

  forceVisible?: boolean;
}

export function LazyMessage({
  children,
  anchorId,
  forceVisible,
}: LazyMessageProps) {
  return (
    <LazyViewportItem
      anchorId={anchorId}
      forceVisible={forceVisible}
      rootMargin={VIEWPORT_MARGIN}
      collapseDelayMs={COLLAPSE_DELAY_MS}
      defaultVisible={true}
      observerSetupDelayFrames={2}
    >
      {children}
    </LazyViewportItem>
  );
}
