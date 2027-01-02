import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'crypto';

import { getEncryptionKey, getEncryptionKeyPrevious } from '@roomote/env';

const ALGORITHM = 'aes-256-gcm';
const SALT_LENGTH = 32;
const IV_LENGTH = 16;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function keyFingerprint(key: string, length: number): string {
  return createHash('sha256').update(key).digest('hex').slice(0, length);
}

function describeEncryptionKey(): string {
  const key = getEncryptionKey();
  const previous = getEncryptionKeyPrevious();
  const current = `ENCRYPTION_KEY(length=${key.length}, fingerprint=${keyFingerprint(key, 12)})`;

  return previous
    ? `${current}; ENCRYPTION_KEY_PREVIOUS(length=${previous.length}, fingerprint=${keyFingerprint(previous, 12)})`
    : current;
}

const derivedKeyCache = new Map<string, Buffer>();
const DERIVED_KEY_CACHE_MAX_ENTRIES = 500;

function deriveKey(encryptionKey: string, salt: Buffer): Buffer {
  const cacheKey = `${keyFingerprint(encryptionKey, 16)}:${salt.toString('base64')}`;

  const cached = derivedKeyCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const derived = scryptSync(encryptionKey, salt, KEY_LENGTH);

  if (derivedKeyCache.size >= DERIVED_KEY_CACHE_MAX_ENTRIES) {
    const oldest = derivedKeyCache.keys().next().value;

    if (oldest !== undefined) {
      derivedKeyCache.delete(oldest);
    }
  }

  derivedKeyCache.set(cacheKey, derived);

  return derived;
}

export function encrypt(text: string): string {
  const salt = randomBytes(SALT_LENGTH);
  const iv = randomBytes(IV_LENGTH);

  const key = deriveKey(getEncryptionKey(), salt);

  const cipher = createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(text, 'utf8'),
    cipher.final(),
  ]);

  const tag = cipher.getAuthTag();

  const combined = Buffer.concat([salt, iv, tag, encrypted]);

  return combined.toString('base64');
}

function decryptWithKey(encryptedText: string, encryptionKey: string): string {
  const combined = Buffer.from(encryptedText, 'base64');

  const salt = combined.subarray(0, SALT_LENGTH);
  const iv = combined.subarray(SALT_LENGTH, SALT_LENGTH + IV_LENGTH);

  const tag = combined.subarray(
    SALT_LENGTH + IV_LENGTH,
    SALT_LENGTH + IV_LENGTH + TAG_LENGTH,
  );

  const encrypted = combined.subarray(SALT_LENGTH + IV_LENGTH + TAG_LENGTH);

  const key = deriveKey(encryptionKey, salt);

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

export type EncryptionKeyGeneration = 'current' | 'previous';

export function decryptWithKeyGeneration(encryptedText: string): {
  plaintext: string;
  key: EncryptionKeyGeneration;
} {
  try {
    return {
      plaintext: decryptWithKey(encryptedText, getEncryptionKey()),
      key: 'current',
    };
  } catch (currentKeyError) {
    const previousKey = getEncryptionKeyPrevious();

    if (!previousKey) {
      throw currentKeyError;
    }

    try {
      return {
        plaintext: decryptWithKey(encryptedText, previousKey),
        key: 'previous',
      };
    } catch {
      throw currentKeyError;
    }
  }
}

export function decrypt(encryptedText: string): string {
  return decryptWithKeyGeneration(encryptedText).plaintext;
}

export function encryptJSON<T>(data: T): string {
  return encrypt(JSON.stringify(data));
}

export function decryptJSON<T>(encryptedText: string): T {
  return JSON.parse(decrypt(encryptedText));
}

export async function decryptSecrets<T = Record<string, string>>(
  encryptedSecrets: string | null | undefined,
): Promise<T | null> {
  if (!encryptedSecrets) {
    return null;
  }

  try {
    return decryptJSON<T>(encryptedSecrets);
  } catch (decryptError) {
    let fallbackValue: T;
    try {
      fallbackValue = JSON.parse(encryptedSecrets) as T;
    } catch (jsonFallbackError) {
      const message =
        `Failed to decrypt secrets: decryptJSON failed (${describeError(decryptError)}); ` +
        `JSON fallback failed (${describeError(jsonFallbackError)}); ` +
        `${describeEncryptionKey()}`;

      console.error(message);
      throw new Error(message);
    }

    console.warn(
      `⚠️ Read an unencrypted secret via the plaintext-JSON fallback; ` +
        `re-save it to encrypt at rest. (${describeError(decryptError)}; ${describeEncryptionKey()})`,
    );

    return fallbackValue;
  }
}

export function decryptText(encryptedString: string): string {
  return decrypt(encryptedString);
}
