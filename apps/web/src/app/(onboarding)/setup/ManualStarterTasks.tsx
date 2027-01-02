'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useTRPC } from '@/trpc/client';
import { generateClientUuid } from '@/lib/client-uuid';
import {
  SETUP_STARTER_TASKS,
  type SetupStarterTaskId,
} from '@/lib/setup-starter-tasks';
import { Button, Checkbox, CircleCheck } from '@/components/system';

import { SetupStartError } from './StepSetupMode';

type StarterTaskProgress = {
  selected?: boolean;
  error?: string;
};

/** Starts suggested tasks directly, without a setup conversation. */
export function ManualStarterTasks({
  repositoryConnected,
  sandboxReady,
  inferenceReady,
}: {
  repositoryConnected: boolean;
  sandboxReady: boolean;
  inferenceReady: boolean;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const [progress, setProgress] = useState<
    Partial<Record<SetupStarterTaskId, StarterTaskProgress>>
  >({});
  // Also knows the tasks started before this page was loaded.
  const startedTasks = useQuery(trpc.setup.startedStarterTasks.queryOptions());
  const startedTaskIds = new Map(
    startedTasks.data?.map(({ starterTaskId, taskId }) => [
      starterTaskId,
      taskId,
    ]),
  );
  // The server starts each task once per request id. Keep the id until every
  // task submitted with it is known to have started, so no retry can start a
  // second copy.
  const request = useRef<{
    id: string;
    unconfirmed: Set<SetupStarterTaskId>;
  } | null>(null);

  const updateTask = (id: SetupStarterTaskId, change: StarterTaskProgress) =>
    setProgress((current) => ({
      ...current,
      [id]: { ...current[id], ...change },
    }));

  const startTasks = useMutation(
    trpc.setup.startStarterTasks.mutationOptions({
      onSuccess: (results) => {
        const started = results.filter((result) => 'taskId' in result);
        for (const result of results) {
          if ('taskId' in result) {
            request.current?.unconfirmed.delete(result.starterTaskId);
            updateTask(result.starterTaskId, {
              selected: false,
              error: undefined,
            });
          } else {
            updateTask(result.starterTaskId, { error: result.error });
          }
        }
        if (request.current?.unconfirmed.size === 0) request.current = null;
        const queryKey = trpc.setup.startedStarterTasks.queryKey();
        queryClient.setQueryData(queryKey, (previous = []) => [
          ...previous.filter((task) =>
            started.every(
              ({ starterTaskId }) => starterTaskId !== task.starterTaskId,
            ),
          ),
          ...started,
        ]);
        void queryClient.invalidateQueries({ queryKey });
      },
      onError: () => {
        // Setup may have changed elsewhere, and tasks may have started.
        for (const queryKey of [
          trpc.setup.sessionStatus.queryKey(),
          trpc.setupNew.status.queryKey(),
          trpc.setup.startedStarterTasks.queryKey(),
        ]) {
          void queryClient.invalidateQueries({ queryKey });
        }
      },
    }),
  );

  const missing = !repositoryConnected
    ? 'Connect a repository first.'
    : !sandboxReady
      ? 'Set up a sandbox first.'
      : !inferenceReady
        ? 'Configure an inference provider first.'
        : null;
  const disabled =
    missing !== null || startTasks.isPending || startedTasks.isPending;
  const selectedIds = SETUP_STARTER_TASKS.filter(
    ({ id }) => progress[id]?.selected && !startedTaskIds.has(id),
  ).map(({ id }) => id);

  const startSelected = () => {
    request.current ??= { id: generateClientUuid(), unconfirmed: new Set() };
    for (const id of selectedIds) {
      request.current.unconfirmed.add(id);
      updateTask(id, { error: undefined });
    }
    startTasks.mutate({
      requestId: request.current.id,
      taskIds: selectedIds,
    });
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1 text-muted-foreground">
        <p>Starting a task uses your configured provider.</p>
        {missing ? <p>{missing}</p> : null}
      </div>
      <ul className="space-y-3">
        {SETUP_STARTER_TASKS.map(({ id, title, description }) => {
          const { selected = false, error } = progress[id] ?? {};
          const taskId = startedTaskIds.get(id);
          const descriptionId = `${idPrefix}-${id}`;
          const details = (
            <span
              id={descriptionId}
              className="block font-normal text-muted-foreground"
            >
              {description}
            </span>
          );
          return (
            <li key={id}>
              {taskId ? (
                <div className="flex items-start gap-2">
                  <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
                  <div>
                    {/* A new tab keeps the checklist open. */}
                    <Link
                      href={`/task/${taskId}`}
                      target="_blank"
                      className="font-medium text-secondary-foreground underline hover:text-foreground"
                    >
                      {title}
                    </Link>
                    {details}
                  </div>
                </div>
              ) : (
                <label className="flex items-start gap-2 has-disabled:text-muted-foreground">
                  <Checkbox
                    className="mt-0.5 border-muted-foreground disabled:border-input disabled:opacity-100"
                    aria-label={title}
                    aria-describedby={descriptionId}
                    checked={selected}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      updateTask(id, { selected: checked === true })
                    }
                  />
                  <span>
                    <span className="font-medium">{title}</span>
                    {details}
                  </span>
                </label>
              )}
              {error && !taskId ? (
                <p role="alert" className="pl-6 text-destructive">
                  {error}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {startTasks.isError ? (
        <SetupStartError
          title="The selected tasks could not be started."
          error={startTasks.error}
        />
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        loading={startTasks.isPending}
        disabled={disabled || selectedIds.length === 0}
        onClick={startSelected}
      >
        Start selected tasks
      </Button>
    </div>
  );
}
