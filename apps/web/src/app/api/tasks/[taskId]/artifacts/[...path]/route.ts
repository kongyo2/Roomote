import { NextRequest, NextResponse } from 'next/server';

import { authorizeRunToken, getArtifactByPath } from '@/lib/server';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ taskId: string; path: string[] }> },
) {
  const authResult = await authorizeRunToken(request);

  if (!authResult.success) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { taskId, path } = await params;

  const versionParam = request.nextUrl.searchParams.get('v');
  const version = versionParam ? parseInt(versionParam, 10) : undefined;

  if (!taskId) {
    return NextResponse.json({ error: 'Missing task ID' }, { status: 400 });
  }

  if (!path || path.length === 0) {
    return NextResponse.json({ error: 'Missing path' }, { status: 400 });
  }

  const artifactPath = path.join('/');

  const artifact = await getArtifactByPath({
    taskId,
    path: artifactPath,
    version,
    auth: {
      userId: authResult.userId,
      isAdmin: authResult.isAdmin,
    },
  });

  if (!artifact) {
    return NextResponse.json(
      { error: 'Artifact not found or access denied' },
      { status: 404 },
    );
  }

  return NextResponse.json({
    id: artifact.id,
    taskId: artifact.taskId,
    runId: artifact.runId,
    path: artifact.path,
    version: artifact.version,
    contentType: artifact.contentType,
    size: artifact.size,
    uploaded: artifact.uploaded,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  });
}
