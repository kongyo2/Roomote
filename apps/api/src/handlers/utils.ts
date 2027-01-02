export function logHandlerError(handlerName: string, error: unknown): void {
  console.error(
    `[${handlerName}] Error:`,
    error instanceof Error ? error.message : String(error),
  );
}

export function toHostFromUrl(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

export function pickHostScopedRepository<T extends { host: string | null }>(
  rows: T[],
  webhookHost: string | null,
): T | undefined {
  if (!webhookHost) {
    return rows[0];
  }

  return (
    rows.find((row) => row.host === webhookHost) ??
    rows.find((row) => row.host === null)
  );
}
