'use client';

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  getSessionStatusLabel,
  type SessionBoardColumn as SessionBoardColumnStatus,
} from '@roomote/types';
import {
  AnimatePresence,
  LayoutGroup,
  MotionConfig,
  motion,
  useReducedMotion,
} from 'motion/react';

import { BasicTooltip, Button, Funnel } from '@/components/system';
import { useSessionStatusMutation } from '@/components/sessions/use-session-status-mutation';
import { useSessionSelectionActive } from '@/components/sessions/SessionSelection';
import {
  canDropSessionBoardCard,
  getSessionBoardDropStatus,
  sessionBoardCollisionDetection,
  sessionBoardKeyboardCoordinates,
  type SessionBoardDragData,
} from '@/components/sessions/session-board-dnd';
import {
  consumeSessionBoardMove,
  registerSessionBoard,
} from '@/components/sessions/session-board-motion';

const BOARD_LAYOUT_TRANSITION = {
  type: 'spring' as const,
  stiffness: 500,
  damping: 38,
  mass: 0.8,
};

const COLUMN_TRANSITION = {
  duration: 0.18,
  ease: 'easeOut' as const,
};

const FLIGHT_TRANSITION = {
  duration: 0.68,
  ease: [0.22, 0.8, 0.24, 1] as const,
  times: [0, 0.18, 0.5, 0.82, 1],
};

const REST_ANIMATION = {
  y: 0,
  scale: 1,
  boxShadow: '0 0 0 0 rgba(0, 0, 0, 0)',
};

const FLIGHT_ANIMATION = {
  // The inner layer adds a small lift arc to the outer position-only layout
  // projection without changing the card's measured layout box.
  y: [0, -7, -18, -8, 0],
  scale: [1, 1.05, 1.1, 1.04, 1],
  boxShadow: [
    '0 0 0 0 rgba(0, 0, 0, 0)',
    '0 8px 16px -12px rgba(0, 0, 0, 0.1)',
    '0 36px 72px -18px rgba(0, 0, 0, 0.38), 0 14px 28px -12px rgba(0, 0, 0, 0.2)',
    '0 8px 16px -12px rgba(0, 0, 0, 0.1)',
    '0 0 0 0 rgba(0, 0, 0, 0)',
  ],
};

const SESSION_BOARD_FILTER_LABELS: Record<SessionBoardColumnStatus, string> = {
  active: 'Show only active sessions',
  needs_input: 'Show only sessions needing input',
  blocked: 'Show only blocked sessions',
  ready: 'Show only ready sessions',
  done: 'Show only completed sessions',
};

type SessionBoardCardRegistry = {
  register: (sessionId: string, column: string) => boolean;
  unregister: (sessionId: string, column: string) => void;
};

type SessionBoardDndState = {
  isDragging: boolean;
  statusMutationPending: boolean;
  isDropTarget: (column: string) => boolean;
  isSourceColumn: (column: string) => boolean;
};

const SessionBoardCardRegistryContext =
  createContext<SessionBoardCardRegistry | null>(null);
const SessionBoardDndContext = createContext<SessionBoardDndState | null>(null);

const COLUMN_HEADER_CLASSES: Partial<Record<SessionBoardColumnStatus, string>> =
  {
    needs_input: 'text-warning',
    blocked: 'text-destructive',
  };

// The link that covers the whole card: a click opens the session, a drag moves
// the card.
function isCardLink(target: EventTarget | null) {
  return (
    target instanceof Element &&
    target.hasAttribute('data-session-board-drag-surface')
  );
}

function isInteractiveDragTarget(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
) {
  if (!(target instanceof Element) || target === currentTarget) return false;
  const interactive = target.closest(
    'a, button, input, textarea, select, [role="button"], [contenteditable="true"], [data-session-board-no-drag]',
  );
  return interactive !== null && !isCardLink(interactive);
}

function getDragData(active: Active): SessionBoardDragData | undefined {
  return active.data.current as SessionBoardDragData | undefined;
}

const sessionBoardAnnouncements: Announcements = {
  onDragStart: ({ active }) => {
    const data = getDragData(active);
    if (!data) return;
    return `Picked up ${data.title}. Current status ${getSessionStatusLabel(data.column)}. Use the arrow keys to choose a status, then press Space or Enter to drop, or Escape to cancel.`;
  },
  onDragOver: ({ active, over }) => {
    const data = getDragData(active);
    if (!data || !over) return;

    const targetStatus = getSessionBoardDropStatus(over.id);
    if (!targetStatus) {
      return `${getSessionStatusLabel(String(over.id))} is not available for manual status changes.`;
    }
    if (targetStatus === data.column) {
      return `${data.title} is already in ${getSessionStatusLabel(targetStatus)}.`;
    }
    return `Over ${getSessionStatusLabel(targetStatus)}. Press Space or Enter to drop.`;
  },
  onDragEnd: ({ active, over }) => {
    const data = getDragData(active);
    if (!data || !over)
      return 'Move canceled because no valid status column was selected.';

    const targetStatus = getSessionBoardDropStatus(over.id);
    if (!targetStatus)
      return 'Move canceled because that column is unavailable.';
    if (targetStatus === data.column) {
      return `${data.title} remains in ${getSessionStatusLabel(data.column)}.`;
    }
    if (!canDropSessionBoardCard(data.column, targetStatus, data.canManage)) {
      return `${data.title} remains in ${getSessionStatusLabel(data.column)}.`;
    }
    return `Dropped ${data.title}. Updating status to ${getSessionStatusLabel(targetStatus)}.`;
  },
  onDragCancel: ({ active }) => {
    const data = getDragData(active);
    return data
      ? `Move canceled. ${data.title} remains in ${getSessionStatusLabel(data.column)}.`
      : 'Move canceled.';
  },
};

export function SessionBoard({ children }: { children: ReactNode }) {
  const cards = useRef(
    new Map<
      string,
      { column: string; removalTimer: ReturnType<typeof setTimeout> | null }
    >(),
  );
  const [activeDrag, setActiveDrag] = useState<{
    column: SessionBoardColumnStatus;
    preview: ReactNode;
    byKeyboard: boolean;
  } | null>(null);
  const reducedMotion = useReducedMotion() ?? false;
  const statusMutation = useSessionStatusMutation();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sessionBoardKeyboardCoordinates,
    }),
  );
  const register = useCallback((sessionId: string, column: string) => {
    const current = cards.current.get(sessionId);
    if (current?.removalTimer) clearTimeout(current.removalTimer);
    cards.current.set(sessionId, { column, removalTimer: null });
    return current !== undefined && current.column !== column;
  }, []);
  const unregister = useCallback((sessionId: string, column: string) => {
    const current = cards.current.get(sessionId);
    if (!current || current.column !== column) return;
    current.removalTimer = setTimeout(
      () => {
        if (cards.current.get(sessionId) === current)
          cards.current.delete(sessionId);
      },
      FLIGHT_TRANSITION.duration * 2 * 1000,
    );
  }, []);
  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = getDragData(event.active);
    if (!data?.canManage) return;
    data.keyboardColumn = undefined;
    setActiveDrag({
      column: data.column,
      preview: data.preview,
      byKeyboard: event.activatorEvent?.type === 'keydown',
    });
  }, []);
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const data = getDragData(event.active);
      const targetStatus = getSessionBoardDropStatus(event.over?.id);
      if (data) data.keyboardColumn = undefined;
      setActiveDrag(null);

      if (
        !data ||
        !targetStatus ||
        targetStatus === data.column ||
        !canDropSessionBoardCard(data.column, targetStatus, data.canManage)
      ) {
        return;
      }

      statusMutation.mutate({
        sessionId: String(event.active.id),
        status: targetStatus,
      });
    },
    [statusMutation],
  );
  const handleDragCancel = useCallback((event: DragCancelEvent) => {
    const data = getDragData(event.active);
    if (data) data.keyboardColumn = undefined;
    setActiveDrag(null);
  }, []);
  const isDropTarget = useCallback(
    (column: string) =>
      activeDrag !== null &&
      !statusMutation.isPending &&
      canDropSessionBoardCard(activeDrag.column, column, true),
    [activeDrag, statusMutation.isPending],
  );
  const isSourceColumn = useCallback(
    (column: string) => activeDrag?.column === column,
    [activeDrag],
  );
  const dndState: SessionBoardDndState = {
    isDragging: activeDrag !== null,
    statusMutationPending: statusMutation.isPending,
    isDropTarget,
    isSourceColumn,
  };

  useLayoutEffect(() => registerSessionBoard(), []);

  // Releasing a card where it was picked up ends in a click on its link. Without
  // this the browser would open the session. Escape ends the drag while the
  // button is still held, so the guard waits for the release.
  const isPointerDrag = activeDrag !== null && !activeDrag.byKeyboard;
  useEffect(() => {
    if (!isPointerDrag) return;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let dragEnded = false;
    let released = false;
    const stopAfterClick = () => setTimeout(() => listeners.abort(), 50);
    const handleRelease = () => {
      released = true;
      if (dragEnded) stopAfterClick();
    };

    window.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        if (dragEnded) listeners.abort();
      },
      options,
    );
    window.addEventListener('mouseup', handleRelease, options);
    window.addEventListener('touchend', handleRelease, options);
    window.addEventListener('touchcancel', handleRelease, options);
    // A new press means that the release happened out of sight.
    window.addEventListener(
      'pointerdown',
      () => {
        if (dragEnded) listeners.abort();
      },
      options,
    );

    return () => {
      dragEnded = true;
      if (released) stopAfterClick();
    };
  }, [isPointerDrag]);

  return (
    <DndContext
      id="session-board-dnd"
      sensors={sensors}
      collisionDetection={sessionBoardCollisionDetection}
      accessibility={{
        announcements: sessionBoardAnnouncements,
        screenReaderInstructions: {
          draggable:
            'To move a session, press Space or Enter. Use the arrow keys to choose another status, then press Space or Enter to drop, or press Escape to cancel.',
        },
      }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <MotionConfig reducedMotion="user">
        <SessionBoardDndContext.Provider value={dndState}>
          <SessionBoardCardRegistryContext.Provider
            value={{ register, unregister }}
          >
            <LayoutGroup id="session-board">
              <div
                data-session-board-dragging={activeDrag !== null}
                className="group/board relative grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3 p-4 md:min-h-0 md:flex-1 md:grid-flow-col md:auto-cols-[minmax(16rem,1fr)] md:grid-cols-none md:overflow-x-auto"
              >
                <AnimatePresence initial={false} mode="popLayout">
                  {children}
                </AnimatePresence>
              </div>
            </LayoutGroup>
          </SessionBoardCardRegistryContext.Provider>
        </SessionBoardDndContext.Provider>
      </MotionConfig>
      {activeDrag
        ? createPortal(
            // Outside the board, so that no scrolling column clips the card.
            // Its edge is a ring: a border would take width from the title.
            <DragOverlay
              dropAnimation={null}
              transition={reducedMotion ? 'none' : undefined}
            >
              <div
                inert
                aria-hidden="true"
                data-session-board-drag-overlay
                className="overflow-hidden rounded-xl bg-card shadow-lg ring-1 ring-input"
              >
                {activeDrag.preview}
              </div>
            </DragOverlay>,
            document.body,
          )
        : null}
    </DndContext>
  );
}

export const SessionBoardColumn = forwardRef<
  HTMLElement,
  {
    column: SessionBoardColumnStatus;
    label: string;
    count: number;
    statusFilter?: SessionBoardColumnStatus;
    children: ReactNode;
  }
>(function SessionBoardColumn(
  { column, label, count, statusFilter, children },
  ref,
) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const reducedMotion = useReducedMotion() ?? false;
  const dnd = useContext(SessionBoardDndContext);
  const isDropTarget = dnd?.isDropTarget(column) ?? false;
  const isSourceColumn = dnd?.isSourceColumn(column) ?? false;
  const isDragging = dnd?.isDragging ?? false;
  const droppable = useDroppable({
    id: column,
    disabled: !isDropTarget,
    data: { column },
  });
  const setRefs = useCallback(
    (node: HTMLElement | null) => {
      droppable.setNodeRef(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [droppable, ref],
  );

  if (count === 0 && !isDropTarget) return null;

  const dropTargetState = !isDragging
    ? 'inactive'
    : droppable.isOver
      ? 'over'
      : isSourceColumn
        ? 'source'
        : isDropTarget
          ? 'available'
          : 'unavailable';
  const dropClasses =
    dropTargetState === 'over'
      ? 'rounded-xl bg-accent ring-2 ring-primary'
      : dropTargetState === 'available'
        ? 'rounded-xl bg-accent/40 ring-1 ring-input'
        : dropTargetState === 'unavailable'
          ? 'opacity-60'
          : '';
  const filterActive = statusFilter === column;
  const filterLabel = filterActive
    ? 'Show all sessions'
    : SESSION_BOARD_FILTER_LABELS[column];

  return (
    <motion.section
      ref={setRefs}
      layout="position"
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reducedMotion ? undefined : { opacity: 0, y: -8 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              layout: BOARD_LAYOUT_TRANSITION,
              opacity: COLUMN_TRANSITION,
              y: COLUMN_TRANSITION,
            }
      }
      aria-labelledby={`session-board-${column}`}
      aria-disabled={isDragging && !isDropTarget ? true : undefined}
      data-session-board-column={column}
      data-session-board-drop-target={dropTargetState}
      className={`relative min-w-0 motion-safe:transition-[background-color,box-shadow,opacity] md:flex md:min-h-0 md:flex-col ${dropClasses}`}
    >
      <header
        data-session-board-column-header={column}
        className={`mb-2 flex cursor-default items-center justify-between gap-2 px-2 py-1.5 md:sticky md:top-0 md:z-10 md:shrink-0 ${COLUMN_HEADER_CLASSES[column] ?? ''}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <h2
            id={`session-board-${column}`}
            className="truncate text-sm font-medium capitalize"
          >
            {label}
          </h2>
          <span className="text-xs">{count}</span>
        </div>
        <BasicTooltip content={filterLabel}>
          <Button
            variant="ghost"
            size="icon"
            className={`size-6 shrink-0 ${filterActive ? 'bg-selected! text-primary!' : ''}`}
            aria-label={filterLabel}
            aria-pressed={filterActive}
            onClick={() => {
              const params = new URLSearchParams(searchParams);
              if (filterActive) params.delete('status');
              else params.set('status', column);
              params.delete('before');
              const nextQuery = params.toString();
              router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname);
            }}
          >
            <Funnel className="size-3" />
          </Button>
        </BasicTooltip>
      </header>
      <div
        data-session-board-card-list={column}
        className="divide-y divide-border rounded-xl border border-border bg-card *:first:rounded-t-xl *:last:rounded-b-xl md:min-h-0 md:flex-1 md:overflow-y-auto md:scroll-thin"
      >
        {children}
        {count === 0 && isDropTarget ? (
          <div className="flex min-h-20 items-center justify-center rounded-xl border border-dashed border-input px-4 text-center text-xs text-muted-foreground">
            Drop here to mark as {label}
          </div>
        ) : null}
      </div>
    </motion.section>
  );
});

export function SessionBoardCard({
  sessionId,
  column,
  title,
  canManage = false,
  children,
}: {
  sessionId: string;
  column: SessionBoardColumnStatus;
  title: string;
  canManage?: boolean;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion() ?? false;
  const registry = useContext(SessionBoardCardRegistryContext);
  const selecting = useSessionSelectionActive();
  const canDrag = canManage && !selecting;
  const dnd = useContext(SessionBoardDndContext);
  const [isFlying, setIsFlying] = useState(false);
  const dragData = useRef<SessionBoardDragData>({
    column,
    canManage,
    title,
  });
  if (dragData.current.column !== column) {
    dragData.current.keyboardColumn = undefined;
  }
  dragData.current.column = column;
  dragData.current.canManage = canManage;
  dragData.current.title = title;
  dragData.current.preview = children;
  const draggable = useDraggable({
    id: sessionId,
    data: dragData.current,
    disabled: !canDrag || dnd?.statusMutationPending === true,
  });

  useLayoutEffect(() => {
    const moved = registry?.register(sessionId, column) ?? false;
    const announcedMove = consumeSessionBoardMove(sessionId, column);
    if ((moved || announcedMove) && !reducedMotion) setIsFlying(true);

    return () => registry?.unregister(sessionId, column);
  }, [column, reducedMotion, registry, sessionId]);

  const isDragging = draggable.isDragging;
  const setDragNodeRef = useCallback(
    (node: HTMLElement | null) => {
      draggable.setNodeRef(node);
      draggable.setActivatorNodeRef(node);
    },
    [draggable],
  );
  const dragListeners = Object.fromEntries(
    Object.entries(draggable.listeners ?? {}).map(([eventName, listener]) => [
      eventName,
      (event: SyntheticEvent) => {
        if (isInteractiveDragTarget(event.target, event.currentTarget)) return;
        listener(event as never);
      },
    ]),
  ) as typeof draggable.listeners;

  return (
    <motion.div
      layout="position"
      layoutId={`session-board-card-${sessionId}`}
      initial={false}
      data-session-board-card-id={sessionId}
      data-session-board-layout-id={`session-board-card-${sessionId}`}
      data-session-board-moving={isFlying ? 'true' : 'false'}
      data-session-board-dragging={isDragging ? 'true' : 'false'}
      className={isFlying ? 'relative z-30 bg-card' : 'relative bg-card'}
    >
      <motion.div
        initial={false}
        animate={isFlying && !reducedMotion ? FLIGHT_ANIMATION : REST_ANIMATION}
        transition={
          isFlying && !reducedMotion ? FLIGHT_TRANSITION : { duration: 0 }
        }
        onAnimationComplete={isFlying ? () => setIsFlying(false) : undefined}
        data-session-board-flight={isFlying ? 'active' : 'resting'}
        style={{ transformOrigin: 'center center' }}
        className="relative w-full"
      >
        <div
          ref={setDragNodeRef}
          className={`focus-inset relative w-full ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''} ${isDragging ? 'opacity-50' : ''}`}
          {...(canDrag ? draggable.attributes : {})}
          {...(canDrag ? dragListeners : {})}
          onDragStart={(event) => {
            // The browser's own link dragging would cancel the card drag.
            if (canDrag && isCardLink(event.target)) event.preventDefault();
          }}
          role={canDrag ? 'group' : undefined}
          aria-label={canDrag ? `Move ${title} to another status` : undefined}
          aria-pressed={undefined}
          title={canDrag ? 'Drag to change session status' : undefined}
          data-session-board-drag-activator={canDrag ? true : undefined}
        >
          {children}
        </div>
      </motion.div>
    </motion.div>
  );
}
