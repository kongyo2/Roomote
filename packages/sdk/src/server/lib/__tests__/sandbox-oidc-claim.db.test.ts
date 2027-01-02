import { claimDueSandboxOidcTargets } from '../sandbox-oidc';

describe('claimDueSandboxOidcTargets (real database)', () => {
  it('executes the raw claim SQL against the live schema', async () => {
    const now = new Date();

    const claimed = await claimDueSandboxOidcTargets({
      now,
      claimUntil: new Date(now.getTime() + 60_000),
      limit: 1,
    });

    expect(Array.isArray(claimed)).toBe(true);
  });
});
