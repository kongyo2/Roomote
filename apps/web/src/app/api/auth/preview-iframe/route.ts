import { NextRequest, NextResponse } from 'next/server';
import {
  createPreviewSession,
  PreviewSessionError,
} from '@/lib/server/preview-session';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const previewUrl = searchParams.get('preview_url');
    const runId = searchParams.get('task_run_id');
    if (!previewUrl || !runId) {
      return NextResponse.json(
        { error: 'Missing required parameters: preview_url, task_run_id' },
        { status: 400 },
      );
    }

    const session = await createPreviewSession({
      runId,
      previewUrl,
    });

    return NextResponse.redirect(session.httpUrl);
  } catch (error) {
    if (error instanceof PreviewSessionError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }

    console.error('Preview iframe auth error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
