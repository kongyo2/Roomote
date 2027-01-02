export function isMissingSlackReplyTargetProcedureError(
  error: unknown,
): boolean {
  if (!(error instanceof Error) || error.name !== 'TRPCClientError') {
    return false;
  }

  const data = (error as { data?: { code?: string } }).data;

  return (
    data?.code === 'NOT_FOUND' ||
    /no .*procedure.* on path/i.test(error.message)
  );
}
