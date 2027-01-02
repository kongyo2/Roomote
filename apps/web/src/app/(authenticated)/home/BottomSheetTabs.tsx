'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { useQuery } from '@tanstack/react-query';

import { BasicTooltip, X } from '@/components/system';
import { cn } from '@/lib/utils';
import { useTRPC } from '@/trpc/client';

import { PullRequestsList } from './PullRequestsList';
import { RecentSessionsList } from './RecentSessionsList';

type HomeTab = 'recent' | 'pullRequests';

type BottomSheetTabsProps = {
  onExpandedChange?: (expanded: boolean) => void;
};

export function BottomSheetTabs({ onExpandedChange }: BottomSheetTabsProps) {
  const trpc = useTRPC();
  const [activeTab, setActiveTab] = useState<HomeTab | null>(null);
  const [renderedTab, setRenderedTab] = useState<HomeTab | null>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const recentTabRef = useRef<HTMLButtonElement>(null);
  const pullRequestsTabRef = useRef<HTMLButtonElement>(null);
  const pullRequestsQuery = useQuery(
    trpc.tasks.recentPullRequests.queryOptions(),
  );

  const isExpanded = activeTab !== null;

  const closeSheet = useCallback(() => {
    setActiveTab(null);
    setPanelHeight(0);
  }, []);

  const onCloseClick = (event: MouseEvent<HTMLButtonElement>) => {
    // The button is disabled once the sheet is closed and would drop the
    // keyboard focus. A click from the keyboard has no click count.
    if (event.detail === 0) {
      const openTabRef =
        activeTab === 'recent' ? recentTabRef : pullRequestsTabRef;
      openTabRef.current?.focus();
    }

    closeSheet();
  };

  const onTabClick = useCallback(
    (tab: HomeTab) => {
      if (activeTab === tab) {
        closeSheet();
        return;
      }

      setActiveTab(tab);
      setRenderedTab(tab);
    },
    [activeTab, closeSheet],
  );

  useLayoutEffect(() => {
    if (!renderedTab || activeTab === null) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      setPanelHeight(contentRef.current?.offsetHeight ?? 0);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [activeTab, renderedTab]);

  useEffect(() => {
    if (!renderedTab || activeTab === null || !contentRef.current) {
      return;
    }

    const contentElement = contentRef.current;
    const resizeObserver = new ResizeObserver(() => {
      setPanelHeight(contentElement.offsetHeight);
    });

    resizeObserver.observe(contentElement);

    return () => {
      resizeObserver.disconnect();
    };
  }, [activeTab, renderedTab]);

  useEffect(() => {
    onExpandedChange?.(isExpanded);
  }, [isExpanded, onExpandedChange]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }

      if (event.code === 'KeyT') {
        event.preventDefault();
        onTabClick('recent');
      }

      if (event.code === 'KeyP') {
        event.preventDefault();
        onTabClick('pullRequests');
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onTabClick]);

  return (
    <div className="mx-auto w-full md:max-w-3xl rounded-t-xl overflow-clip border border-b-0 border-border">
      <div className="overflow-hidden">
        <div className="flex divide-x divide-border items-center text-sm font-medium transition-all bg-card">
          <BasicTooltip content="Opt/Alt + T">
            <button
              ref={recentTabRef}
              type="button"
              onClick={() => onTabClick('recent')}
              className={cn(
                'focus-inset pl-4 pr-5 py-3 cursor-pointer font-semibold text-left transition-colors text-nowrap',
                activeTab === 'recent'
                  ? 'selected-tab'
                  : 'text-muted-foreground hover:text-accent-foreground',
              )}
            >
              Recent Sessions
            </button>
          </BasicTooltip>

          <BasicTooltip content="Opt/Alt + P">
            <button
              ref={pullRequestsTabRef}
              type="button"
              onClick={() => onTabClick('pullRequests')}
              className={cn(
                'focus-inset px-5 py-3 cursor-pointer font-semibold text-left transition-colors text-nowrap',
                activeTab === 'pullRequests'
                  ? 'selected-tab'
                  : 'text-muted-foreground hover:text-accent-foreground',
              )}
            >
              Recent PRs
              {pullRequestsQuery.data
                ? ` (${pullRequestsQuery.data.openCount})`
                : null}
            </button>
          </BasicTooltip>

          <div className="ml-auto flex min-w-0 items-center">
            <button
              type="button"
              onClick={onCloseClick}
              disabled={!isExpanded}
              aria-label="Close bottom sheet"
              className={cn(
                'relative mr-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-all duration-500 delay-150 hover:text-foreground',
                isExpanded ? 'top-0 opacity-100' : 'top-6 opacity-0',
              )}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div
          className="overflow-hidden bg-card transition-[height] duration-500 ease-in-out"
          style={{ height: panelHeight }}
          onTransitionEnd={(event) => {
            if (event.propertyName === 'height' && activeTab === null) {
              setRenderedTab(null);
            }
          }}
        >
          <div
            ref={contentRef}
            className="max-h-56 overflow-y-auto border-t border-border md:max-h-[calc(var(--effective-viewport-height)-26rem)]"
          >
            {renderedTab === 'recent' ? (
              <RecentSessionsList enabled={activeTab === 'recent'} />
            ) : renderedTab === 'pullRequests' ? (
              <PullRequestsList enabled={activeTab === 'pullRequests'} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
