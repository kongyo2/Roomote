import { db, eq, sql, teamsInstallations } from '@roomote/db/server';

export type TeamsPrimaryConversation = {
  conversationId: string;
  serviceUrl: string;
  conversationType: string | null;
};

export async function findTeamsPrimaryConversation(): Promise<TeamsPrimaryConversation | null> {
  const installations = await db
    .select({
      installationKey: teamsInstallations.installationKey,
      conversationId: teamsInstallations.conversationId,
      serviceUrl: teamsInstallations.serviceUrl,
      conversationType: teamsInstallations.conversationType,
    })
    .from(teamsInstallations)
    .where(eq(teamsInstallations.isActive, true))
    .orderBy(sql`${teamsInstallations.lastActivityAt} DESC NULLS LAST`)
    .limit(20);

  const usable = installations.filter(
    (installation) => installation.conversationId && installation.serviceUrl,
  );
  const preferred =
    usable.find((installation) =>
      installation.installationKey.startsWith('team:'),
    ) ?? usable[0];

  if (!preferred?.serviceUrl) {
    return null;
  }

  return {
    conversationId: preferred.conversationId,
    serviceUrl: preferred.serviceUrl,
    conversationType: preferred.conversationType,
  };
}
