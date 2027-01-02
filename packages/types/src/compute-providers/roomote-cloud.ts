export const ROOMOTE_CLOUD_BACKENDS = ['modal', 'broker'] as const;

export type RoomoteCloudBackend = (typeof ROOMOTE_CLOUD_BACKENDS)[number];

export const DEFAULT_ROOMOTE_CLOUD_BACKEND: RoomoteCloudBackend = 'modal';

export const ROOMOTE_CLOUD_BACKEND_ENV_VAR = 'ROOMOTE_CLOUD_BACKEND';

export const ROOMOTE_CLOUD_BROKER_URL_ENV_VAR = 'ROOMOTE_CLOUD_BROKER_URL';

export const ROOMOTE_CLOUD_SLUG_ENV_VAR = 'ROOMOTE_CLOUD_SLUG';

export function resolveRoomoteCloudSlug(
  env: Partial<Record<string, string | undefined>>,
): string | null {
  return env[ROOMOTE_CLOUD_SLUG_ENV_VAR]?.trim() || null;
}

export const ROOMOTE_CLOUD_APP_NAME_ENV_VAR = 'ROOMOTE_CLOUD_APP_NAME';

export function resolveRoomoteCloudModalAppName(
  env: Partial<Record<string, string | undefined>>,
): string | undefined {
  const explicit = env[ROOMOTE_CLOUD_APP_NAME_ENV_VAR]?.trim();

  if (explicit) {
    return explicit;
  }

  const slug = resolveRoomoteCloudSlug(env);

  return slug ? `roomote-${slug}` : undefined;
}

export function isRoomoteCloudBackend(
  value: string,
): value is RoomoteCloudBackend {
  return ROOMOTE_CLOUD_BACKENDS.includes(value as RoomoteCloudBackend);
}

export function resolveRoomoteCloudBackend(
  env: Partial<Record<string, string | undefined>>,
): RoomoteCloudBackend {
  const value = env[ROOMOTE_CLOUD_BACKEND_ENV_VAR]?.trim();

  if (!value) {
    return DEFAULT_ROOMOTE_CLOUD_BACKEND;
  }

  if (!isRoomoteCloudBackend(value)) {
    throw new Error(
      `Unsupported ${ROOMOTE_CLOUD_BACKEND_ENV_VAR} "${value}"; supported backends: ${ROOMOTE_CLOUD_BACKENDS.join(', ')}`,
    );
  }

  return value;
}
