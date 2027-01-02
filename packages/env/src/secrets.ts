import { Env } from './index';

export const SECRET_NAMES = [
  'ENCRYPTION_KEY',
  'ENCRYPTION_KEY_PREVIOUS',
  'ARTIFACT_SIGNING_KEY',
  'ARTIFACT_SIGNING_KEY_PREVIOUS',
  'DASHBOARD_PASSWORD',
  'BETTER_AUTH_SECRET',
] as const;

export type SecretName = (typeof SECRET_NAMES)[number];

export interface SecretProvider {
  getSecret(name: SecretName): string | undefined;
}

class EnvSecretProvider implements SecretProvider {
  getSecret(name: SecretName): string | undefined {
    return Env[name] || undefined;
  }
}

let activeProvider: SecretProvider = new EnvSecretProvider();

export function getSecretProvider(): SecretProvider {
  return activeProvider;
}

export function setSecretProvider(provider: SecretProvider): void {
  activeProvider = provider;
}

export function resetSecretProvider(): void {
  activeProvider = new EnvSecretProvider();
}

function requireSecret(name: SecretName): string {
  const value = activeProvider.getSecret(name);
  if (!value) {
    throw new Error(`Secret ${name} is not configured`);
  }
  return value;
}

export function getEncryptionKey(): string {
  return requireSecret('ENCRYPTION_KEY');
}

export function getEncryptionKeyPrevious(): string | undefined {
  return activeProvider.getSecret('ENCRYPTION_KEY_PREVIOUS') || undefined;
}

export function getArtifactSigningKey(): string {
  return requireSecret('ARTIFACT_SIGNING_KEY');
}

export function getArtifactSigningKeyPrevious(): string | undefined {
  return activeProvider.getSecret('ARTIFACT_SIGNING_KEY_PREVIOUS');
}

export function getDashboardPassword(): string {
  return requireSecret('DASHBOARD_PASSWORD');
}

export function resolveDashboardPassword(): string | undefined {
  return activeProvider.getSecret('DASHBOARD_PASSWORD') || undefined;
}

export function getBetterAuthSecret(): string {
  return (
    activeProvider.getSecret('BETTER_AUTH_SECRET') ||
    getEncryptionKeyPrevious() ||
    getEncryptionKey()
  );
}
