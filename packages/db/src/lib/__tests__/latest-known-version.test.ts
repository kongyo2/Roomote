import { eq } from 'drizzle-orm';

import { db } from '../../db';
import { deploymentSettings } from '../../schema';
import { recordLatestKnownVersion } from '../telemetry-ids';

describe('recordLatestKnownVersion', () => {
  const readVersion = () =>
    db.query.deploymentSettings.findFirst({
      where: eq(deploymentSettings.id, 'default'),
      columns: { latestKnownVersion: true, latestVersionCheckedAt: true },
    });

  beforeEach(async () => {
    await db.delete(deploymentSettings);
  });

  afterEach(async () => {
    await db.delete(deploymentSettings);
  });

  it('stores the latest version and clears it when no release exists', async () => {
    await recordLatestKnownVersion('v9.9.9', new Date('2026-01-01T00:00:00Z'));
    await expect(readVersion()).resolves.toMatchObject({
      latestKnownVersion: 'v9.9.9',
    });

    const checkedAt = new Date('2026-01-02T00:00:00Z');
    await recordLatestKnownVersion(null, checkedAt);
    await expect(readVersion()).resolves.toEqual({
      latestKnownVersion: null,
      latestVersionCheckedAt: checkedAt,
    });
  });
});
