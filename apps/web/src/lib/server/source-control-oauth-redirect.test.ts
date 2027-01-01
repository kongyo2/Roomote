import {
  addSourceControlOAuthResult,
  buildManualSetupSourceControlReturnTarget,
  buildSetupSessionSourceControlReturnTarget,
  normalizeSourceControlOAuthReturnTarget,
  resolveSourceControlOAuthReturnTarget,
  SOURCE_CONTROL_SETTINGS_PATH,
  SOURCE_CONTROL_SETUP_PATH,
} from './source-control-oauth-redirect';

describe('source-control OAuth redirect handling', () => {
  it('defaults incomplete setup flows to the source-control step', () => {
    expect(
      resolveSourceControlOAuthReturnTarget({
        setupOpen: true,
      }),
    ).toBe(SOURCE_CONTROL_SETUP_PATH);
  });

  it('never returns a completed deployment to setup', () => {
    expect(
      resolveSourceControlOAuthReturnTarget({
        setupOpen: false,
        requestedTarget: '/setup?step=source-control-connect',
      }),
    ).toBe(SOURCE_CONTROL_SETTINGS_PATH);
  });

  it('rejects external OAuth return targets', () => {
    expect(
      normalizeSourceControlOAuthReturnTarget('https://evil.example'),
    ).toBe(null);
    expect(normalizeSourceControlOAuthReturnTarget('//evil.example')).toBe(
      null,
    );
  });

  it('preserves settings queries without adding a setup sync marker', () => {
    expect(
      addSourceControlOAuthResult(
        '/settings/source-control?tab=source-control',
        'gitea',
        'connected',
      ),
    ).toBe('/settings/source-control?tab=source-control&gitea=connected');
  });

  it('adds the sync marker only for setup returns', () => {
    expect(
      addSourceControlOAuthResult(
        SOURCE_CONTROL_SETUP_PATH,
        'gitlab',
        'connected',
      ),
    ).toBe('/setup?step=source-control-connect&gitlab=connected&sync=1');
  });

  it('builds a provider-preserving setup Session return target', () => {
    const target = buildSetupSessionSourceControlReturnTarget({
      sessionId: '11111111-1111-4111-8111-111111111111',
      provider: 'gitlab',
    });

    expect(target).toBe(
      '/sessions/11111111-1111-4111-8111-111111111111?setup=source-control&provider=gitlab',
    );
    expect(addSourceControlOAuthResult(target, 'gitlab', 'connected')).toBe(
      '/sessions/11111111-1111-4111-8111-111111111111?setup=source-control&provider=gitlab&gitlab=connected&sync=1',
    );
  });

  it('preserves first-party provider errors on the setup Session return', () => {
    const target = buildSetupSessionSourceControlReturnTarget({
      sessionId: '11111111-1111-4111-8111-111111111111',
      provider: 'gitea',
    });
    expect(
      addSourceControlOAuthResult(
        target,
        'gitea',
        'error',
        'The user cancelled authorization.',
      ),
    ).toContain('reason=The+user+cancelled+authorization.');
  });

  it('builds a manual setup return target with and without a provider', () => {
    expect(buildManualSetupSourceControlReturnTarget()).toBe(
      '/setup?setup=source-control',
    );
    expect(
      buildManualSetupSourceControlReturnTarget({ provider: 'bitbucket' }),
    ).toBe('/setup?setup=source-control&provider=bitbucket');
  });

  it('marks a manual setup return for repository sync', () => {
    expect(
      addSourceControlOAuthResult(
        buildManualSetupSourceControlReturnTarget({ provider: 'gitlab' }),
        'gitlab',
        'connected',
      ),
    ).toBe(
      '/setup?setup=source-control&provider=gitlab&gitlab=connected&sync=1',
    );
  });

  it('returns a manual setup flow to Settings only after setup completes', () => {
    const requestedTarget = buildManualSetupSourceControlReturnTarget({
      provider: 'gitea',
    });

    expect(
      resolveSourceControlOAuthReturnTarget({
        setupOpen: true,
        requestedTarget,
      }),
    ).toBe(requestedTarget);
    expect(
      resolveSourceControlOAuthReturnTarget({
        setupOpen: false,
        requestedTarget,
      }),
    ).toBe(SOURCE_CONTROL_SETTINGS_PATH);
  });
});
