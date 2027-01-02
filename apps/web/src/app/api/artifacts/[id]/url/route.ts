import { NextRequest, NextResponse } from 'next/server';

import {
  authorizeRunToken,
  getArtifactById,
  generateOwnedDownloadUrl,
} from '@/lib/server';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await authorizeRunToken(request);

  if (!authResult.success) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;

  if (!id) {
    return NextResponse.json({ error: 'Missing artifact ID' }, { status: 400 });
  }

  const taskId = request.nextUrl.searchParams.get('taskId');

  if (!taskId) {
    return NextResponse.json(
      { error: 'Missing taskId query parameter' },
      { status: 400 },
    );
  }

  const artifact = await getArtifactById({
    taskId,
    artifactId: id,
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

  if (!artifact.uploaded) {
    return NextResponse.json(
      { error: 'Artifact has not been uploaded yet' },
      { status: 400 },
    );
  }

  const downloadUrl = await generateOwnedDownloadUrl(
    artifact.taskId
      ? { taskId: artifact.taskId }
      : { sessionId: artifact.sessionId! },
    artifact.id,
    artifact.path,
    artifact.version,
  );

  return NextResponse.json({
    url: downloadUrl,
    path: artifact.path,
    version: artifact.version,
    contentType: artifact.contentType,
    size: artifact.size,
  });
}
