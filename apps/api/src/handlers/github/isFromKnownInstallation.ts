import {
  db,
  eq,
  githubInstallations,
  githubPendingInstallations,
} from '@roomote/db/server';

export async function isFromKnownInstallation(
  eventName: string,
  rawPayload: string,
): Promise<boolean> {
  let action: string | undefined;
  let installationId: number | undefined;
  let accountId: number | undefined;

  try {
    const parsed: unknown = JSON.parse(rawPayload);

    if (typeof parsed !== 'object' || parsed === null) {
      return true;
    }

    const payload = parsed as {
      action?: unknown;
      installation?: { id?: unknown; account?: { id?: unknown } | null } | null;
    };

    action = typeof payload.action === 'string' ? payload.action : undefined;
    installationId =
      typeof payload.installation?.id === 'number'
        ? payload.installation.id
        : undefined;
    accountId =
      typeof payload.installation?.account?.id === 'number'
        ? payload.installation.account.id
        : undefined;
  } catch {
    return true;
  }

  if (eventName === 'installation' && action === 'created') {
    if (accountId === undefined) {
      return false;
    }

    const pendingInstallation =
      await db.query.githubPendingInstallations.findFirst({
        where: eq(githubPendingInstallations.appId, accountId),
        columns: { id: true },
      });

    return pendingInstallation !== undefined;
  }

  if (installationId === undefined) {
    return true;
  }

  const installation = await db.query.githubInstallations.findFirst({
    where: eq(githubInstallations.installationId, installationId),
    columns: { id: true },
  });

  return installation !== undefined;
}
