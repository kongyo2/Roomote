import {
  type AuthTokenContext,
  type RunTokenContext,
  type SourceControlTokenMetadata,
} from '@roomote/types';
import { db, taskRuns, eq } from '@roomote/db/server';

import {
  fetchResolvedRuntimeEnvVars,
  createSourceControlTokenForTaskRun,
  resolveTaskRunSourceControlProviders,
} from './dequeue-helpers';

export async function fetchSnapshotEnv(
  _auth: AuthTokenContext | RunTokenContext,
  input: { runId: number },
): Promise<{
  envVars: Record<string, string>;
  gitHubToken: string;
  sourceControlToken: SourceControlTokenMetadata;
  taskId: string;
}> {
  const tag = '[fetchSnapshotEnv]';
  const { runId } = input;

  const taskRun = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });

  if (!taskRun) {
    throw new Error(`${tag} Task run not found: ${runId}`);
  }

  const sourceControlProviders =
    await resolveTaskRunSourceControlProviders(taskRun);
  const deploymentEnvVars = await fetchResolvedRuntimeEnvVars(undefined, {
    sourceControlProvider: sourceControlProviders,
    includeSandboxOpenRouterApiKey: Boolean(taskRun.payload.environmentId),
  });

  const sourceControlToken = await createSourceControlTokenForTaskRun(
    taskRun,
    tag,
  );

  if (!sourceControlToken) {
    throw new Error(
      `${tag} Failed to create source control token for task run ${runId}`,
    );
  }

  if (sourceControlToken.artifactsPatch) {
    const existingArtifacts =
      taskRun.artifacts &&
      typeof taskRun.artifacts === 'object' &&
      !Array.isArray(taskRun.artifacts)
        ? (taskRun.artifacts as Record<string, unknown>)
        : {};

    await db
      .update(taskRuns)
      .set({
        artifacts: {
          ...existingArtifacts,
          ...sourceControlToken.artifactsPatch,
        },
      })
      .where(eq(taskRuns.id, taskRun.id));
  }

  const envVars = { ...deploymentEnvVars, ...sourceControlToken.envVars };
  const gitHubToken = envVars.GH_TOKEN ?? '';

  return { envVars, gitHubToken, sourceControlToken, taskId: taskRun.taskId };
}
