'use client';

import { Moon } from '@/components/system';

import type { TaskRunDetail } from '@/lib/server';
import {
  Message,
  MessageContent,
  Tool,
  ToolHeader,
} from '@/components/ai-elements';

import { isTaskRunSnapshotting } from '../sidebar-actions/utils';

interface SleepWakeMessagesProps {
  taskRun: TaskRunDetail;
}

export const SleepWakeMessages = ({ taskRun }: SleepWakeMessagesProps) => {
  const isSnapshotting = isTaskRunSnapshotting(taskRun);

  const hasSnapshot = !!taskRun.snapshotId;

  if (!isSnapshotting && !hasSnapshot) {
    return null;
  }

  return (
    <>
      <Message from="assistant" className="chat-tool-use-message">
        <MessageContent>
          <Tool defaultOpen={false}>
            <ToolHeader
              action={isSnapshotting ? 'Going to sleep' : 'Went to sleep'}
              icon={Moon}
              state={isSnapshotting ? 'input-available' : 'output-available'}
              collapsible={false}
            />
          </Tool>
        </MessageContent>
      </Message>
    </>
  );
};
