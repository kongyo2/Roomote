import { client } from './client';

export const hasKey = (provider: string) =>
  client.userApiKeys.hasKey.query({ provider });

export const getDecryptedKey = (provider: string) =>
  client.userApiKeys.getDecryptedKey.query({ provider });
