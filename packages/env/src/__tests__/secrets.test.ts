import { afterEach, describe, expect, it } from 'vitest';

import { CONTROL_PLANE_ENV_VAR_NAMES } from '@roomote/types';

import {
  SECRET_NAMES,
  getArtifactSigningKeyPrevious,
  getBetterAuthSecret,
  getDashboardPassword,
  getEncryptionKey,
  getEncryptionKeyPrevious,
  getSecretProvider,
  resetSecretProvider,
  setSecretProvider,
  type SecretName,
  type SecretProvider,
} from '../secrets';

function fakeProvider(
  values: Partial<Record<SecretName, string>>,
): SecretProvider {
  return { getSecret: (name) => values[name] };
}

describe('secret provider', () => {
  afterEach(() => {
    resetSecretProvider();
  });

  it('defaults to the environment-backed provider', () => {
    expect(getEncryptionKey()).toBe('local-roomote-encryption-key-0001');
    expect(getDashboardPassword()).toBe('roomote-local-admin');
  });

  it('routes accessors through a swapped-in provider', () => {
    setSecretProvider(
      fakeProvider({
        ENCRYPTION_KEY: 'kms-encryption-key',
        ARTIFACT_SIGNING_KEY: 'kms-artifact-key',
        DASHBOARD_PASSWORD: 'kms-dashboard-password',
      }),
    );

    expect(getEncryptionKey()).toBe('kms-encryption-key');
    expect(getDashboardPassword()).toBe('kms-dashboard-password');
    expect(getArtifactSigningKeyPrevious()).toBeUndefined();
  });

  it('returns the previous artifact signing key when the provider supplies one', () => {
    setSecretProvider(
      fakeProvider({ ARTIFACT_SIGNING_KEY_PREVIOUS: 'rotated-key' }),
    );
    expect(getArtifactSigningKeyPrevious()).toBe('rotated-key');
  });

  it('throws for a required secret the provider cannot resolve', () => {
    setSecretProvider(fakeProvider({}));
    expect(() => getEncryptionKey()).toThrow(
      /ENCRYPTION_KEY is not configured/,
    );
  });

  it('resets back to the default provider', () => {
    setSecretProvider(fakeProvider({ ENCRYPTION_KEY: 'temp' }));
    resetSecretProvider();
    expect(getSecretProvider().getSecret('ENCRYPTION_KEY')).toBe(
      'local-roomote-encryption-key-0001',
    );
  });

  it('prefers a dedicated BETTER_AUTH_SECRET when configured', () => {
    setSecretProvider(
      fakeProvider({
        BETTER_AUTH_SECRET: 'dedicated-auth-secret',
        ENCRYPTION_KEY: 'enc-key',
      }),
    );
    expect(getBetterAuthSecret()).toBe('dedicated-auth-secret');
  });

  it('falls back to ENCRYPTION_KEY when BETTER_AUTH_SECRET is unset', () => {
    setSecretProvider(fakeProvider({ ENCRYPTION_KEY: 'enc-key' }));
    expect(getBetterAuthSecret()).toBe('enc-key');
  });

  it('returns the previous encryption key only while one is configured', () => {
    setSecretProvider(fakeProvider({ ENCRYPTION_KEY: 'enc-key' }));
    expect(getEncryptionKeyPrevious()).toBeUndefined();

    setSecretProvider(
      fakeProvider({
        ENCRYPTION_KEY: 'enc-key',
        ENCRYPTION_KEY_PREVIOUS: 'old-enc-key',
      }),
    );
    expect(getEncryptionKeyPrevious()).toBe('old-enc-key');
  });

  it('keeps signing sessions with the old key while ENCRYPTION_KEY rotates', () => {
    setSecretProvider(
      fakeProvider({
        ENCRYPTION_KEY: 'new-enc-key',
        ENCRYPTION_KEY_PREVIOUS: 'old-enc-key',
      }),
    );
    expect(getBetterAuthSecret()).toBe('old-enc-key');
  });

  it('prefers BETTER_AUTH_SECRET over the previous encryption key', () => {
    setSecretProvider(
      fakeProvider({
        BETTER_AUTH_SECRET: 'dedicated-auth-secret',
        ENCRYPTION_KEY: 'new-enc-key',
        ENCRYPTION_KEY_PREVIOUS: 'old-enc-key',
      }),
    );
    expect(getBetterAuthSecret()).toBe('dedicated-auth-secret');
  });

  it('keeps every named secret in the agent-sandbox denylist', () => {
    for (const name of SECRET_NAMES) {
      expect(CONTROL_PLANE_ENV_VAR_NAMES.has(name), name).toBe(true);
    }
  });
});
