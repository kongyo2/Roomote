type SuggestionTaskState = {
  taskId: string;
  title?: string | null;
  latestRun?: {
    status?: string | null;
    taskPhase?: string | null;
  } | null;
  artifacts?: ReadonlyArray<unknown> | null;
};

export function computeTaskStateRevision(
  tasks: ReadonlyArray<SuggestionTaskState>,
): string {
  if (tasks.length === 0) {
    return '';
  }

  const input = tasks
    .map(
      (task) =>
        `${task.taskId}:${task.title ?? ''}:${task.latestRun?.status ?? ''}:${task.latestRun?.taskPhase ?? ''}:${task.artifacts?.length ?? 0}`,
    )
    .sort()
    .join('|');

  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash * 33) ^ input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}
