const SLACK_RESUME_LOCK_PREFIX = 'slack:resume-lock:';

export function getSlackResumeLockKey(
  threadTs: string,
  taskId: string,
): string {
  return `${SLACK_RESUME_LOCK_PREFIX}${threadTs}:${encodeURIComponent(taskId)}`;
}
