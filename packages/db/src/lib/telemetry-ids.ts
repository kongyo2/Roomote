import { nanoid } from 'nanoid';

import { Env } from '@roomote/env';

import { db } from '../db';
import { deploymentSettings, users } from '../schema';
import { eq, isNull, and } from 'drizzle-orm';

const DEFAULT_DEPLOYMENT_ID = 'default';

const ANALYTICS_ID_LENGTH = 12;

export function generateAnalyticsId(): string {
  return nanoid(ANALYTICS_ID_LENGTH);
}

export async function getInstanceAnalyticsId(): Promise<string> {
  if (Env.R_INSTANCE_ID) {
    return Env.R_INSTANCE_ID;
  }

  const existing = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: { instanceAnalyticsId: true },
  });

  if (existing?.instanceAnalyticsId) {
    return existing.instanceAnalyticsId;
  }

  const candidate = generateAnalyticsId();

  if (!existing) {
    await db
      .insert(deploymentSettings)
      .values({
        id: DEFAULT_DEPLOYMENT_ID,
        instanceAnalyticsId: candidate,
        setupCompletedAt: null,
      })
      .onConflictDoNothing({ target: deploymentSettings.id });
  }

  await db
    .update(deploymentSettings)
    .set({ instanceAnalyticsId: candidate, updatedAt: new Date() })
    .where(
      and(
        eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
        isNull(deploymentSettings.instanceAnalyticsId),
      ),
    );

  const settled = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: { instanceAnalyticsId: true },
  });

  if (!settled?.instanceAnalyticsId) {
    throw new Error('Failed to initialize the instance analytics id');
  }

  return settled.instanceAnalyticsId;
}

export async function getUserAnalyticsId(
  userId: string,
): Promise<string | null> {
  const existing = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { analyticsId: true },
  });

  if (existing === undefined) {
    return null;
  }

  if (existing.analyticsId) {
    return existing.analyticsId;
  }

  const candidate = generateAnalyticsId();

  await db
    .update(users)
    .set({ analyticsId: candidate })
    .where(and(eq(users.id, userId), isNull(users.analyticsId)));

  const settled = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { analyticsId: true },
  });

  return settled?.analyticsId ?? null;
}

export async function recordLatestKnownVersion(
  latestVersion: string | null,
  checkedAt: Date = new Date(),
): Promise<void> {
  await db
    .insert(deploymentSettings)
    .values({
      id: DEFAULT_DEPLOYMENT_ID,
      latestKnownVersion: latestVersion,
      latestVersionCheckedAt: checkedAt,
      setupCompletedAt: null,
    })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: {
        latestKnownVersion: latestVersion,
        latestVersionCheckedAt: checkedAt,
        updatedAt: checkedAt,
      },
    });
}
