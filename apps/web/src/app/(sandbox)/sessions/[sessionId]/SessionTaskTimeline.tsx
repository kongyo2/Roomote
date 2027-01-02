'use client';

import { useQuery } from '@tanstack/react-query';

import { useTRPC } from '@/trpc/client';

import { DelegatedTaskCard } from '../../task/[taskId]/messages/acp/DelegatedTaskCard';
import { useOpenSessionTaskPanel } from './session-task-panel-context';

export function SessionTaskTimeline({
  sessionId,
  initialTasks,
}: {
  sessionId: string;
  initialTasks: Array<{ taskId: string; title: string | null }>;
}) {
  const trpc = useTRPC();
  const openTaskPanel = useOpenSessionTaskPanel();
  const { data } = useQuery(trpc.sessions.byId.queryOptions({ sessionId }));
  const tasks = data?.tasks ?? initialTasks;

  if (tasks.length === 0) return null;

  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-2 @[600px]:px-6">
      <div className="mx-auto w-full max-w-3xl">
        {tasks.map((task) => (
          <DelegatedTaskCard
            key={task.taskId}
            taskId={task.taskId}
            prompt={task.title}
            onOpen={(taskId) => openTaskPanel?.(taskId)}
          />
        ))}
      </div>
    </div>
  );
}
