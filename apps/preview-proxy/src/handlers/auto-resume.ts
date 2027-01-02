import {
  type TaskPayload,
  TaskPayloadKind,
  activeRunStatuses,
  populateSnapshotResumeCommunicationMetadata,
  populateSnapshotResumeSlackMetadata,
  restoreSnapshotResumeVisiblePromptFields,
  type PreviewTokenContext,
} from '@roomote/types';
import { taskRuns, and, eq, inArray } from '@roomote/db/server';
import {
  enqueueTask,
  SnapshotResumeAlreadyExistsError,
} from '@roomote/cloud-agents/server';

import { db } from '../lib/db';
import { logger, escapeForLog } from '../lib/logger';
import type { ResolvedRequest } from '../services/resolver';

export async function triggerAutoResume(
  resolution: ResolvedRequest,
  authToken: PreviewTokenContext,
): Promise<{
  success: boolean;
  newRunId?: number;
  error?: string;
}> {
  const { taskRun, snapshotId } = resolution;

  if (!taskRun || !snapshotId) {
    logger.warn(
      {
        hasTaskRun: !!taskRun,
        hasSnapshotId: !!snapshotId,
      },
      'Missing required fields for auto-resume',
    );
    return { success: false, error: 'Missing required fields for auto-resume' };
  }

  const identifierLog = {
    sourceRunId: taskRun.id,
    snapshotId: escapeForLog(snapshotId),
  };

  try {
    const existingResume = await db.query.taskRuns.findFirst({
      where: and(
        eq(taskRuns.sourceRunId, taskRun.id),
        eq(taskRuns.taskId, taskRun.taskId),
        inArray(taskRuns.status, [...activeRunStatuses]),
      ),
      columns: { id: true, status: true },
    });

    if (existingResume) {
      logger.info(
        { ...identifierLog, existingRunId: existingResume.id },
        'Resume task run already in progress',
      );
      return { success: true, newRunId: existingResume.id };
    }

    const sourcePayload = taskRun.payload as {
      repo?: string;
      environmentId?: string;
    } | null;

    if (!sourcePayload?.repo) {
      logger.warn(
        identifierLog,
        'Source task run has no repository information',
      );
      return {
        success: false,
        error: 'Source task run has no repository information',
      };
    }

    logger.info(
      {
        ...identifierLog,
        repo: escapeForLog(sourcePayload.repo),
        environmentId: sourcePayload.environmentId
          ? escapeForLog(sourcePayload.environmentId)
          : null,
      },
      'Creating auto-resume task run',
    );
    const payload: TaskPayload<typeof TaskPayloadKind.SnapshotResume> = {
      repo: sourcePayload.repo,
      environmentId: sourcePayload.environmentId,
      port: taskRun.port ?? undefined,
      sourceSnapshotId: snapshotId,
      sourceRunId: taskRun.id,
    };
    populateSnapshotResumeSlackMetadata(payload, {
      sourcePayload: taskRun.payload,
    });
    populateSnapshotResumeCommunicationMetadata(payload, {
      sourcePayload: taskRun.payload,
    });
    restoreSnapshotResumeVisiblePromptFields(payload, sourcePayload);

    const resumeLaunch = await enqueueTask({
      task: {
        type: TaskPayloadKind.SnapshotResume,
        sourceSnapshotId: snapshotId,
        sourceRunId: taskRun.id,
        payload,
      },
      actingUserId: taskRun.actingUserId ?? authToken.userId ?? null,
    });

    logger.info(
      {
        ...identifierLog,
        runId: resumeLaunch.id,
      },
      'Auto-resume launch created successfully',
    );

    return { success: true, newRunId: resumeLaunch.id };
  } catch (error) {
    if (error instanceof SnapshotResumeAlreadyExistsError) {
      logger.info(
        { ...identifierLog, existingRunId: error.existingRunId },
        'Concurrent resume task run already created',
      );
      return { success: true, newRunId: error.existingRunId };
    }

    logger.error({ error, ...identifierLog }, 'Failed to trigger auto-resume');

    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to create resume task run',
    };
  }
}
