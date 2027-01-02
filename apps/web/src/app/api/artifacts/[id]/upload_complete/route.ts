import { NextRequest, NextResponse } from 'next/server';

import { and, db, taskArtifacts, eq } from '@roomote/db/server';

import { authorizeRunToken } from '@/lib/server';
import { canAccessTask } from '@/lib/server/custom-automation-task-access';

export const runtime = 'nodejs';

export async function POST(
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

  if (!(await canAccessTask(authResult, taskId))) {
    return NextResponse.json(
      { error: 'Artifact not found or access denied' },
      { status: 404 },
    );
  }

  const artifact = await db.query.taskArtifacts.findFirst({
    where: and(eq(taskArtifacts.taskId, taskId), eq(taskArtifacts.id, id)),
  });

  if (!artifact) {
    return NextResponse.json(
      { error: 'Artifact not found or access denied' },
      { status: 404 },
    );
  }

  await db
    .update(taskArtifacts)
    .set({
      uploaded: true,
      updatedAt: new Date(),
    })
    .where(eq(taskArtifacts.id, id));

  return new NextResponse(null, { status: 200 });
}
