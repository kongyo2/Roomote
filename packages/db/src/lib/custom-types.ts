import { customType } from 'drizzle-orm/pg-core';

import { decryptWithKeyGeneration, encryptJSON, encrypt } from './encryption';

function passThroughCiphertext(
  value: string,
  isValidPlaintext: (plaintext: string) => boolean,
): string | null {
  if (value.length < 88 || !/^[A-Za-z0-9+/]+=*$/.test(value)) {
    return null;
  }

  try {
    const { plaintext, key } = decryptWithKeyGeneration(value);

    if (!isValidPlaintext(plaintext)) {
      return null;
    }

    return key === 'current' ? value : encrypt(plaintext);
  } catch {
    return null;
  }
}

function isJson(plaintext: string): boolean {
  try {
    JSON.parse(plaintext);
    return true;
  } catch {
    return false;
  }
}

function encryptedJsonToDriver<TData>(
  value: TData | string | null,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const ciphertext = passThroughCiphertext(value, isJson);
    if (ciphertext !== null) {
      return ciphertext;
    }

    return encryptJSON(value);
  }

  return encryptJSON(value as TData);
}

function encryptedTextToDriver(value: string | null): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const ciphertext = passThroughCiphertext(value, () => true);
    if (ciphertext !== null) {
      return ciphertext;
    }

    return encrypt(value);
  }

  return null;
}

export function isEncryptedColumn(column: unknown): boolean {
  const mapTo = (column as { mapTo?: unknown } | null)?.mapTo;
  return mapTo === encryptedJsonToDriver || mapTo === encryptedTextToDriver;
}

export function encryptedJson<TData = Record<string, string>>(name: string) {
  return customType<{
    data: string | null;
    driverData: string | null;
    notNull: false;
    default: false;
  }>({
    dataType() {
      return 'text';
    },
    toDriver: encryptedJsonToDriver<TData>,
    fromDriver(value: unknown): string | null {
      if (value === null || value === undefined) {
        return null;
      }

      if (typeof value !== 'string') {
        throw new Error(
          'Expected string value from database for encrypted JSON',
        );
      }

      return value;
    },
  })(name);
}

export function encryptedText(name: string) {
  return customType<{
    data: string | null;
    driverData: string | null;
    notNull: false;
    default: false;
  }>({
    dataType() {
      return 'text';
    },
    toDriver: encryptedTextToDriver,
    fromDriver(value: unknown): string | null {
      if (value === null || value === undefined) {
        return null;
      }

      if (typeof value !== 'string') {
        throw new Error(
          'Expected string value from database for encrypted text',
        );
      }

      return value;
    },
  })(name);
}
