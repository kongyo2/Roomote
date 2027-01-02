import { db } from '../db';
import { checkMigrationReadiness } from '../lib/migration-readiness';

describe('migration readiness against the test database', () => {
  it('reports a push-managed schema as unmanaged', async () => {
    await expect(checkMigrationReadiness(db)).resolves.toEqual({
      state: 'unmanaged',
    });
  });
});
