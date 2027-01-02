import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Env } from '@/lib/server';
import { bootstrapWebRuntimeEnv } from '@/lib/server/bootstrap-runtime-env';
import {
  buildTeamsAppManifest,
  buildTeamsAppPackage,
} from '@/lib/server/teams-app-package';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEAMS_MANIFEST_SHORT_NAME_MAX_LENGTH = 30;

export async function GET(request: Request) {
  await bootstrapWebRuntimeEnv();

  const searchParams = new URL(request.url).searchParams;
  const botAppId = searchParams.get('botAppId')?.trim();
  const botName = searchParams.get('botName')?.trim() || undefined;

  if (!botAppId || !GUID_PATTERN.test(botAppId)) {
    return new Response(JSON.stringify({ error: 'invalid_bot_app_id' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (botName && botName.length > TEAMS_MANIFEST_SHORT_NAME_MAX_LENGTH) {
    return new Response(JSON.stringify({ error: 'invalid_bot_name' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const appUrl = Env.R_PUBLIC_URL ?? Env.R_APP_URL;
  const [colorIcon, outlineIcon] = await Promise.all([
    readFile(path.join(process.cwd(), 'public', 'teams-app-icon-color.png')),
    readFile(path.join(process.cwd(), 'public', 'teams-app-icon-outline.png')),
  ]);

  const packageZip = buildTeamsAppPackage({
    manifestJson: buildTeamsAppManifest({ botAppId, appUrl, botName }),
    colorIcon,
    outlineIcon,
  });

  return new Response(new Uint8Array(packageZip), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="roomote-teams-app.zip"',
      'Cache-Control': 'no-store',
    },
  });
}
