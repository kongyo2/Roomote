import {
  TaskPayloadKind,
  getFastAgentParentFromPayload,
  getSlackThreadTsFromTaskPayload,
} from '@roomote/types';
import {
  type DequeuedResumeTaskRun as PreparedResumeTaskRun,
  sdk,
} from '@roomote/sdk/client';

import { captureWorkerException } from '../monitoring/sentry';
import { runTask } from '../run-task';
import { getLinearSessionIdFromResumePayload } from '../run-task/linear-resume-payload';
import { linearAgentCallbacks } from '../callbacks/linear-agent';
import { slackMentionCallbacks } from '../callbacks/slack-mention';
import { mergeRunTaskCallbacks } from '../callbacks/communication';
import { getSlackLiveTaskStreamRunTaskCallbacks } from '../callbacks/slack-live-task-stream';

import { buildWorkspaceConfig, executeTaskRun } from './utils';

export async function resume(runId: number): Promise<boolean> {
  return executeTaskRun<PreparedResumeTaskRun>({
    runId,
    setupMode: 'full',
    preserveGitState: true,
    fetchFn: async (id, workerReleaseMetadata) =>
      sdk.taskRuns.resume(
        { runId: id, ...workerReleaseMetadata },
        {
          onBootstrapFailure: (error, taskRun) => {
            captureWorkerException(error, {
              runId: taskRun.id,
              stage: 'resume.dequeueTaskRun.bootstrapFailure',
              taskId: taskRun.taskId,
              taskType: taskRun.payloadKind,
            });
          },
        },
      ),
    workspaceConfigFn: async ({
      sourceEnvironmentId: environmentId,
      sourceRepo: repo,
      sourceSelectedRepositories: selectedRepositories,
    }) => buildWorkspaceConfig({ environmentId, repo, selectedRepositories }),
    runFn: async ({
      jobContext,
      userEnvVars,
      workspace,
      workspacePath,
      usesSharedWorkspaceRoot,
      repoPaths,
      repoLocalSkills,
      onDemandRepositories,
      workspaceReadinessWarnings,
      backgroundEnvironmentSetup,
      callbacks: defaultCallbacks,
      context,
      logger,
      workerEnv,
    }) => {
      const isLinearResume =
        jobContext.taskRun.payloadKind === TaskPayloadKind.SnapshotResume &&
        Boolean(
          jobContext.task?.linearSessionId ??
          getLinearSessionIdFromResumePayload(jobContext.taskRun.payload),
        );

      const isFastAgentChildResume =
        getFastAgentParentFromPayload(jobContext.taskRun.payload) !== null;
      const isSlackResume =
        jobContext.taskRun.payloadKind === TaskPayloadKind.SnapshotResume &&
        !isFastAgentChildResume &&
        Boolean(
          jobContext.task?.slackThreadTs ??
          getSlackThreadTsFromTaskPayload(jobContext.taskRun.payload),
        );

      const callbacks = isLinearResume
        ? mergeRunTaskCallbacks(
            linearAgentCallbacks,
            getSlackLiveTaskStreamRunTaskCallbacks(jobContext.taskRun),
          )
        : isSlackResume
          ? mergeRunTaskCallbacks(
              slackMentionCallbacks,
              getSlackLiveTaskStreamRunTaskCallbacks(jobContext.taskRun),
            )
          : defaultCallbacks;

      if ((isLinearResume || isSlackResume) && jobContext.harnessSessionId) {
        context.sessionId = jobContext.harnessSessionId;
        context.parentTaskId = jobContext.harnessSessionId;
        context.taskId = jobContext.taskRun.taskId;
      }

      return runTask({
        ...jobContext,
        envVars: jobContext.envVars,
        userEnvVars,
        workspacePath,
        prompt: '',
        harnessInstructions: jobContext.harnessInstructions,
        requestedWorkKind: jobContext.requestedWorkKind,
        task: jobContext.task,
        usesSharedWorkspaceRoot,
        repoPaths,
        repoLocalSkills,
        onDemandRepositories,
        workspaceReadinessWarnings,
        backgroundEnvironmentSetup,
        orgAgentInstructions: jobContext.orgAgentInstructions,
        agentInstructions:
          'environmentConfig' in workspace
            ? workspace.environmentConfig.agentInstructions
            : undefined,
        environmentConfig:
          'environmentConfig' in workspace
            ? workspace.environmentConfig
            : undefined,
        callbacks,
        context,
        logger,
        harnessSessionId: jobContext.harnessSessionId,
        workerEnv,
      });
    },
  });
}
