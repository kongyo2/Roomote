export function getPublicAppUrl(env: {
  R_APP_URL: string;
  R_PUBLIC_URL?: string | undefined;
}): string {
  return env.R_PUBLIC_URL ?? env.R_APP_URL;
}
