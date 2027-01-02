import { NextRequest, NextResponse } from 'next/server';

import { createPreviewToken } from '@roomote/auth';
import {
  db,
  eq,
  resolveEffectivePreviewRuntimeConfig,
  tasks,
} from '@roomote/db/server';

import { Env, getSignedInAuthContext } from '@/lib/server';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const resolvedPreviewRuntimeConfig =
      await resolveEffectivePreviewRuntimeConfig({
        runtimeEnv: process.env,
        defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
        defaultPreviewDomains: Env.PREVIEW_DOMAINS,
      });
    const previewDomainsRaw =
      resolvedPreviewRuntimeConfig.effective.previewDomains;

    if (!previewDomainsRaw) {
      console.error('PREVIEW_DOMAINS environment variable is not configured');

      return NextResponse.json(
        { error: 'Service misconfigured' },
        { status: 500 },
      );
    }

    const previewDomains = previewDomainsRaw
      .split(',')
      .map((d) => d.trim().split(':')[0])
      .filter(Boolean);

    const searchParams = request.nextUrl.searchParams;
    const taskId = searchParams.get('task_id');
    const state = searchParams.get('state');
    const redirectUri = searchParams.get('redirect_uri');

    if (!taskId || !state || !redirectUri) {
      return NextResponse.json(
        { error: 'Missing required parameters' },
        { status: 400 },
      );
    }

    try {
      const redirectUrl = new URL(redirectUri);

      const isValidDomain = previewDomains.some(
        (domain) =>
          redirectUrl.hostname === domain ||
          redirectUrl.hostname.endsWith(`.${domain}`),
      );

      if (!isValidDomain) {
        return NextResponse.json(
          { error: 'Invalid redirect URI' },
          { status: 400 },
        );
      }
    } catch {
      return NextResponse.json(
        { error: 'Invalid redirect URI format' },
        { status: 400 },
      );
    }

    const authResult = await getSignedInAuthContext();

    if (!authResult.success) {
      const appBaseUrl = new URL(Env.R_APP_URL);

      const returnUrl = new URL(request.url);
      returnUrl.protocol = appBaseUrl.protocol;
      returnUrl.hostname = appBaseUrl.hostname;
      returnUrl.port = appBaseUrl.port;

      const signInUrl = new URL('/sign-in', appBaseUrl.origin);
      signInUrl.searchParams.set('redirect_url', returnUrl.toString());
      return NextResponse.redirect(signInUrl);
    }

    const userId = authResult.userId;

    const task = await db.query.tasks.findFirst({
      where: eq(tasks.id, taskId),
    });

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found or access denied' },
        { status: 404 },
      );
    }

    const token = await createPreviewToken({
      userId,
      timeoutSeconds: Env.PREVIEW_TOKEN_TTL_SECONDS,
    });

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('state', state);
    callbackUrl.searchParams.set('token', token);

    return NextResponse.redirect(callbackUrl);
  } catch (error) {
    console.error('Preview auth error:', error);

    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
