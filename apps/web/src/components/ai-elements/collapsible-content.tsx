'use client';

import {
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { cn } from '@/lib/utils';
import { Button, ChevronDownIcon } from '../system';

const DEFAULT_MAX_HEIGHT = 300;

export type CollapsibleToggleRenderProps = {
  isExpanded: boolean;
  toggle: () => void;
};

type CollapsibleContentProps = HTMLAttributes<HTMLDivElement> & {
  maxCollapsedHeight?: number;
  renderToggle?: (props: CollapsibleToggleRenderProps) => ReactNode;
};

const DefaultCollapsibleToggle = ({
  isExpanded,
  toggle,
}: CollapsibleToggleRenderProps) => (
  <Button variant="ghost" size="sm" onClick={toggle}>
    {isExpanded ? 'Less' : 'More'}
    <ChevronDownIcon
      className={cn('size-3 transition-transform', isExpanded && 'rotate-180')}
    />
  </Button>
);

export const CollapsibleContent = ({
  children,
  className,
  maxCollapsedHeight = DEFAULT_MAX_HEIGHT,
  renderToggle,
  ...props
}: CollapsibleContentProps) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  const toggle = useCallback(() => setIsExpanded((prev) => !prev), []);

  const measure = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    setIsOverflowing(el.scrollHeight > maxCollapsedHeight);
  }, [maxCollapsedHeight]);

  useEffect(() => {
    measure();

    const el = contentRef.current;
    if (!el) return;

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  const needsCollapse = isOverflowing && !isExpanded;

  const Toggle = renderToggle ?? DefaultCollapsibleToggle;

  return (
    <div className={cn('relative', className)} {...props}>
      <div
        ref={contentRef}
        className={cn('overflow-hidden', needsCollapse && 'mask-fade-bottom')}
        style={
          needsCollapse ? { maxHeight: `${maxCollapsedHeight}px` } : undefined
        }
      >
        {children}
      </div>

      {isOverflowing && <Toggle isExpanded={isExpanded} toggle={toggle} />}
    </div>
  );
};
