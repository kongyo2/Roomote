import { eq } from 'drizzle-orm';

import { db } from '../db';
import { slackInstallationChannels, slackInstallations } from '../schema';
import type { SlackInstallation } from '../types';

export async function findActiveSlackInstallationForChannel(
  channelId: string,
  expectedTeamId?: string,
): Promise<SlackInstallation | null> {
  const mappings = await db.query.slackInstallationChannels.findMany({
    where: eq(slackInstallationChannels.channelId, channelId),
    with: { slackInstallation: true },
    limit: 2,
  });

  if (mappings.length > 0) {
    const owner = mappings[0]!.slackInstallation;
    return mappings.length === 1 &&
      owner.isActive &&
      (expectedTeamId === undefined || owner.teamId === expectedTeamId)
      ? owner
      : null;
  }

  if (expectedTeamId !== undefined) return null;

  const active = await db.query.slackInstallations.findMany({
    where: eq(slackInstallations.isActive, true),
    limit: 2,
  });
  return active.length === 1 ? active[0]! : null;
}
