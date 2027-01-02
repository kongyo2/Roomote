import {
  TaskPayloadKind,
  RunStatus,
  getCommunicationChannelFromTaskPayload,
  getCommunicationMessageIdFromTaskPayload,
  getCommunicationProviderFromTaskPayload,
  getCommunicationServiceUrlFromTaskPayload,
  getCommunicationThreadIdFromTaskPayload,
  getFastAgentParentFromPayload,
  getTriggerableBackgroundAutomationDescriptorByKey,
  getTriggerableBackgroundAutomationSettingsHash,
  isExitedRunStatus,
  parseConflictResolutionSummary,
  resolveComputeProviderTarget,
  stripRunErrorMarkers,
  type TaskRunErrorCode,
} from '@roomote/types';
import {
  formatMarkdownLink,
  TASK_RUNTIME_FAILURE_TEXT,
  TASK_STARTUP_FAILURE_TEXT,
} from '@roomote/communication/chat-messages';
import { DiscordCommunicationProvider } from '@roomote/communication/discord-provider';
import { createAgentMailCommunicationProviderFromRuntimeCredentials } from '../agentmail-communication';
import { createTeamsCommunicationProviderFromRuntimeCredentials } from '../teams-communication';
import { createTelegramCommunicationProviderFromRuntimeCredentials } from '../telegram-communication';
import { Env, isBrainConfigured } from '@roomote/env';
import {
  type TaskRun,
  type Task,
  type TaskPullRequest,
  buildPendingEnvironmentSnapshotMatchForTaskRun,
  db,
  getAutomationRuntime,
  getCustomAutomationById,
  taskRuns,
  taskPullRequests,
  deploymentSettings,
  markTaskStartParallelCountEndedAt,
  maybeEnqueueBrainMemoryEvent,
  markEnvironmentVerificationFailedIfCurrent,
  recordTaskRunLifecycleEvent,
  recordSilentAutomationResultForRun,
  resolveDefaultComputeProvider,
  slackInstallations,
  slackUserMappings,
  syncTaskStateFromRuns,
  terminateCredentialEgressWorkloadsForRun,
  updatePendingEnvironmentSnapshot,
  asc,
  eq,
  and,
  isNotNull,
  tasks,
  resolveDiscordRuntimeCredentials,
} from '@roomote/db/server';
import {
  buildTerminalReviewStatus,
  distillTaskRunTurnMemory,
  finalizeGithubPrReviewComment,
  getTaskUrl,
  getTaskSessionUrl,
  releaseTaskRun,
  retryFailedTaskStart,
  suggestSlackQuestionChannels,
} from '@roomote/cloud-agents/server';
import { captureTaskSettled } from '@roomote/telemetry/server';
import {
  createTaskRunGitHubToken,
  createIssueComment,
  deleteReaction,
  fetchIssueCommentWithToken,
  getCheckRun,
  updateCheckRun,
} from '@roomote/github';
import { revokeTaskRunScopedGitLabTokens } from '@roomote/gitlab';
import {
  formatConflictResolutionFailureComment,
  formatConflictResolutionSuccessComment,
  getPersistedConflictResolutionCompletion,
  readConflictResolutionSummary,
} from './conflict-resolution-comments';
import { cleanupSandboxOidcTargetsForTaskRun } from '../sandbox-oidc';
import { notifySourceRunOnSettle } from './notify-source-run-on-settle';
import { notifyFastAgentParentOnSettle } from './notify-fast-agent-parent-on-settle';
import { notifyWebTaskInitiatorOnSettle } from './notify-web-task-initiator-on-settle';
import { enqueueWebTaskInitiatorSettleNotification } from './enqueue-web-task-initiator-settle-notification';
import { settleLiveTaskMessageOnExit } from './settle-live-task-message-on-exit';
import {
  refreshTaskSessionTitleOnCompletion,
  refreshTaskTitleOnCompletion,
} from './record-task-message-envelope';
import { getRedis } from '@roomote/redis';
import { resolveSlackTaskRunRouting } from './slack-task-run-routing';
import {
  acquireGithubPrReviewLifecycleLock,
  getGithubPrReviewCheckResult,
} from './github-pr-review-check';
import {
  SlackNotifier,
  getSlackStartedMessageTs,
  refreshAutomationRootFooter,
  SLACK_RUNTIME_FAILURE_TEXT,
  SLACK_STARTUP_FAILURE_TEXT,
} from '@roomote/slack';
import { LinearClient } from '@roomote/linear';
import { ensureSnapshotResumeGitHubFollowUpFallback } from './ensure-snapshot-resume-github-follow-up-fallback';
import {
  escapeSlackMrkdwnText,
  formatChannelProviderError,
} from './channel-provider-error-text';
import { findLinearDeploymentMcpConnection } from '../mcp/linear-connections';
import { getValidAccessToken } from '../mcp/data';
import {
  findSlackConversationSubjectByUserId,
  recordSlackConversationMessageBestEffort,
} from '../slack-conversation-log';
import {
  buildAutomationIconUrl,
  buildCustomAutomationSettingsUrl,
  buildManagerSlackSettingsUrl,
} from '../manager-slack';
import { resolveAutomationResultSubtitle } from '../automation-result-metadata';

const DEFAULT_LOCAL_R_APP_URL = 'http://localhost:13000';
const DEFAULT_DEPLOYMENT_ID = 'default';

type FinishedRun = TaskRun & { task: Task };

function getCustomAutomationIdFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const customAutomationId = (payload as { customAutomationId?: unknown })
    .customAutomationId;
  return typeof customAutomationId === 'string' && customAutomationId
    ? customAutomationId
    : null;
}

async function refreshFinishedAutomationSlackResult(
  run: FinishedRun,
): Promise<void> {
  const automationKey = run.task.initiatorAutomation;
  if (!automationKey) return;

  const { channel, teamId, threadTs } = await resolveSlackTaskRunRouting(run);
  if (!channel || !threadTs) return;

  let automationLabel: string;
  let automationIcon: string;
  let configureUrl: string;
  let scheduleMode: string | null;

  if (automationKey === 'custom_automation') {
    const siblingRuns = await db.query.taskRuns.findMany({
      columns: { payload: true },
      where: eq(taskRuns.taskId, run.taskId),
      orderBy: [asc(taskRuns.createdAt)],
    });
    const customAutomationId = siblingRuns
      .map((siblingRun) => getCustomAutomationIdFromPayload(siblingRun.payload))
      .find((id) => id !== null);
    if (!customAutomationId) return;

    const automation = await getCustomAutomationById(customAutomationId);
    if (!automation) return;
    automationLabel = automation.name;
    automationIcon = 'zap';
    configureUrl = buildCustomAutomationSettingsUrl(automation.id);
    scheduleMode = automation.scheduleMode;
  } else {
    const descriptor =
      getTriggerableBackgroundAutomationDescriptorByKey(automationKey);
    const settingsHash = descriptor
      ? getTriggerableBackgroundAutomationSettingsHash(descriptor.automationKey)
      : null;
    if (!descriptor || !settingsHash) return;

    automationLabel = descriptor.label;
    automationIcon = descriptor.slackIcon;
    configureUrl = buildManagerSlackSettingsUrl(settingsHash);
    scheduleMode = (await getAutomationRuntime(descriptor.automationKey))
      .scheduleMode;
  }

  const slackInstallation = await db.query.slackInstallations.findFirst({
    where: teamId
      ? and(
          eq(slackInstallations.isActive, true),
          eq(slackInstallations.teamId, teamId),
        )
      : eq(slackInstallations.isActive, true),
  });
  if (!slackInstallation?.botAccessToken) return;

  const subtitle = await resolveAutomationResultSubtitle({
    taskId: run.taskId,
    runId: run.id,
    scheduleMode,
  });
  if (!subtitle) return;

  await refreshAutomationRootFooter({
    slack: new SlackNotifier(slackInstallation.botAccessToken),
    channelId: channel,
    messageTs: threadTs,
    automationLabel,
    automationIconUrl: buildAutomationIconUrl(automationIcon),
    configureUrl,
    subtitle,
    taskUrl: getTaskUrl({
      taskId: run.taskId,
      utm: { campaign: run.payloadKind, source: 'slack' },
    }),
    taskId: run.taskId,
  });
}

export const finishRun = async ({
  id,
  status,
  error,
  errorCode,
}: {
  id: number;
  status:
    | RunStatus.Completed
    | RunStatus.Failed
    | RunStatus.Canceled
    | RunStatus.Idle;
  error?: string;
  errorCode?: TaskRunErrorCode;
}) => {
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, id),
    with: { task: true },
  });

  if (!run) {
    return;
  }

  const task = run.task;

  if (status === RunStatus.Failed && run.cancelRequestedAt != null) {
    console.log(
      `[finishRun] Persisting the failed finalization of run ${id} as canceled: a stop was requested at ${run.cancelRequestedAt.toISOString()}`,
    );
    status = RunStatus.Canceled;
  }

  try {
    await releaseTaskRun(run);
  } catch (error) {
    console.error(
      `[finishRun] Failed to release lock for run ${id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const { payloadKind } = run;
  const sanitizedError = stripRunErrorMarkers(error);
  const channelProviderError = formatChannelProviderError(sanitizedError);

  const now = new Date();
  const existingResult =
    run.result && typeof run.result === 'object' && !Array.isArray(run.result)
      ? (run.result as Record<string, unknown>)
      : {};
  const runtimeTaskId =
    typeof existingResult.runtimeTaskId === 'string'
      ? existingResult.runtimeTaskId
      : null;
  const lifecycleEvent =
    status === RunStatus.Completed
      ? {
          eventType: 'completed' as const,
          message: 'Task run finished successfully.',
        }
      : status === RunStatus.Failed
        ? {
            eventType: 'failed' as const,
            message: 'Task run finished with a failure.',
          }
        : status === RunStatus.Canceled
          ? {
              eventType: 'decision' as const,
              message: 'Task run was canceled.',
            }
          : {
              eventType: 'decision' as const,
              message:
                'Task run transitioned to idle while the machine remained alive.',
            };

  await db.transaction(async (tx) => {
    await tx
      .update(taskRuns)
      .set({
        status,
        taskPhase: status === RunStatus.Idle ? run.taskPhase : null,
        sleepAt: status === RunStatus.Idle ? run.sleepAt : null,
        error: sanitizedError,
        errorCode: errorCode ?? null,
        canceledAt: status === RunStatus.Canceled ? now : run.canceledAt,
        completedAt: status === RunStatus.Canceled ? null : now,
      })
      .where(eq(taskRuns.id, id));

    await syncTaskStateFromRuns(tx, run.taskId);

    await markTaskStartParallelCountEndedAt(tx, {
      runId: id,
      endedAt: now,
    });

    await recordTaskRunLifecycleEvent(tx, {
      runId: run.id,
      taskId: run.taskId,
      eventType: lifecycleEvent.eventType,
      message: lifecycleEvent.message,
      details: {
        stage: 'finish_task_run',
        status,
        vendor: run.vendor ?? null,
        machineId: run.machineId ?? null,
        sourceSnapshotId: run.sourceSnapshotId ?? null,
        workerReleaseTag: run.workerReleaseTag ?? null,
        workerVersion: run.workerVersion ?? null,
        workerCommit: run.workerCommit ?? null,
        runtimeTaskId,
        previousTaskPhase: run.taskPhase ?? null,
        previousSleepAt: run.sleepAt?.toISOString() ?? null,
        previousSleepRequestedAt: run.sleepRequestedAt?.toISOString() ?? null,
        previousSnapshotRequestedAt:
          run.snapshotRequestedAt?.toISOString() ?? null,
        previousSnapshotCreatedAt: run.snapshotCreatedAt?.toISOString() ?? null,
        previousWorkerHeartbeatAt: run.workerHeartbeatAt?.toISOString() ?? null,
        sleepAt: status === RunStatus.Idle ? run.sleepAt?.toISOString() : null,
        taskPhase: status === RunStatus.Idle ? run.taskPhase : null,
        error: sanitizedError ?? null,
        errorCode: errorCode ?? null,
        terminalReason: isExitedRunStatus(status)
          ? {
              kind: 'terminal',
              status,
              errorCode: errorCode ?? null,
              message: sanitizedError ?? null,
            }
          : null,
      },
      createdAt: now,
    });

    if (status === RunStatus.Completed) {
      await maybeEnqueueBrainMemoryForCompletedRun(tx, id);
    }

    if (status !== RunStatus.Idle) {
      await terminateCredentialEgressWorkloadsForRun(
        id,
        status === RunStatus.Completed
          ? 'completed'
          : status === RunStatus.Failed
            ? 'failed'
            : 'stopped',
        tx,
      );
    }
  });

  const fastAgentParent = getFastAgentParentFromPayload(run.payload);
  const automaticallyRetried = await maybeRetryFailedStart({
    run: { ...run, status, error: sanitizedError ?? run.error },
    status,
    hasFastAgentParent: Boolean(fastAgentParent),
  });

  await cleanupTerminalRunResources(run, status);

  if (automaticallyRetried) {
    void captureTaskSettled(run.id, RunStatus.Failed, errorCode);
    return;
  }

  if (status === RunStatus.Completed && task.initiatorAutomation) {
    try {
      await recordSilentAutomationResultForRun(id);
    } catch (resultError) {
      console.error(
        `[finishRun] Failed to record silent automation outcome for run ${id}: ${resultError instanceof Error ? resultError.message : String(resultError)}`,
      );
    }
  }

  if (status !== RunStatus.Idle) {
    try {
      await refreshFinishedAutomationSlackResult(run);
    } catch (refreshError) {
      console.error(
        `[finishRun] Failed to refresh Slack automation result metadata for run ${id}: ${
          refreshError instanceof Error
            ? refreshError.message
            : String(refreshError)
        }`,
      );
    }
  }

  if (
    payloadKind === TaskPayloadKind.SnapshotEnvironment &&
    (status === RunStatus.Failed || status === RunStatus.Canceled)
  ) {
    try {
      await failPendingEnvironmentSnapshotForRun(run);
    } catch (err) {
      console.error(
        `[finishRun] Failed to record environment snapshot failure for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  const verifiesEnvironmentId =
    run.payload &&
    typeof run.payload === 'object' &&
    !Array.isArray(run.payload)
      ? (run.payload as Record<string, unknown>).verifiesEnvironmentId
      : null;
  if (
    typeof verifiesEnvironmentId === 'string' &&
    (status === RunStatus.Failed || status === RunStatus.Canceled)
  ) {
    try {
      await markEnvironmentVerificationFailedIfCurrent(db, {
        environmentId: verifiesEnvironmentId,
        verificationTaskId: run.taskId,
        error:
          status === RunStatus.Canceled
            ? 'The verification task was canceled before reporting a result.'
            : 'The verification task failed before reporting a result.',
      });
    } catch (verificationError) {
      console.error(
        `[finishRun] Failed to record environment verification failure for run ${id}: ${
          verificationError instanceof Error
            ? verificationError.message
            : String(verificationError)
        }`,
      );
    }
  }

  await notifySourceRunOnSettle(
    { ...run, error: sanitizedError ?? run.error },
    status,
    run.task.title,
  );
  if (status !== RunStatus.Idle) {
    const notification = await notifyWebTaskInitiatorOnSettle(run, status);
    if (notification === 'failed') {
      await enqueueWebTaskInitiatorSettleNotification({
        runId: run.id,
        taskId: run.taskId,
        status,
      });
    }
  }
  const parentSettleNotification = notifyFastAgentParentOnSettle(
    {
      ...run,
      error: sanitizedError ?? run.error,
      errorCode: errorCode ?? run.errorCode,
    },
    status,
    run.task.title,
  );
  const awaitAgentMailFailureAdmission =
    status === RunStatus.Failed &&
    getCommunicationProviderFromTaskPayload(run.payload) === 'agentmail' &&
    Boolean(fastAgentParent);
  const agentMailParentAdmissionFailed = awaitAgentMailFailureAdmission
    ? (await parentSettleNotification) === 'failed'
    : false;
  if (!awaitAgentMailFailureAdmission) {
    void parentSettleNotification;
  }
  void settleLiveTaskMessageOnExit(run, status, run.task.title);

  if (
    status === RunStatus.Completed ||
    status === RunStatus.Failed ||
    status === RunStatus.Canceled
  ) {
    void captureTaskSettled(run.id, status, errorCode);
  }

  if (
    (status === RunStatus.Idle || status === RunStatus.Completed) &&
    run.payloadKind !== TaskPayloadKind.SnapshotEnvironment
  ) {
    void distillTaskRunTurnMemory({
      runId: run.id,
      taskId: run.taskId,
      userId: run.task.initiatorUserId,
      workflow: run.task.workflow,
      requeue: true,
    });
  }

  if (status === RunStatus.Completed || status === RunStatus.Failed) {
    try {
      await refreshTaskTitleOnCompletion({
        taskId: run.taskId,
        runId: run.id,
      });
    } catch (error) {
      console.warn(
        `[finishRun] Failed to refresh final title for run ${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  } else if (status === RunStatus.Canceled) {
    try {
      await refreshTaskSessionTitleOnCompletion({ taskId: run.taskId });
    } catch (error) {
      console.warn(
        `[finishRun] Failed to refresh final Session title for run ${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  if (payloadKind === TaskPayloadKind.SnapshotResume) {
    try {
      await ensureSnapshotResumeGitHubFollowUpFallback({ resumeRunId: run.id });
    } catch (err) {
      console.error(
        `[finishRun] Failed to enqueue deferred SnapshotResume GitHub fallback for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (task.workflow === 'pr_review') {
    await cleanupGithubPrReviewArtifacts(run, status);
  }

  if (status === RunStatus.Failed && task.slackThreadTs) {
    try {
      await sendSlackFailureNotification(run, channelProviderError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Slack failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (
    status === RunStatus.Failed &&
    !task.slackThreadTs &&
    getCommunicationProviderFromTaskPayload(run.payload) === 'teams'
  ) {
    try {
      await sendTeamsFailureNotification(run, channelProviderError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Teams failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (
    status === RunStatus.Failed &&
    !task.slackThreadTs &&
    getCommunicationProviderFromTaskPayload(run.payload) === 'discord'
  ) {
    try {
      await sendDiscordFailureNotification(run, channelProviderError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Discord failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (
    status === RunStatus.Failed &&
    !task.slackThreadTs &&
    getCommunicationProviderFromTaskPayload(run.payload) === 'telegram'
  ) {
    try {
      await sendTelegramFailureNotification(run, channelProviderError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Telegram failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (
    status === RunStatus.Failed &&
    !task.slackThreadTs &&
    getCommunicationProviderFromTaskPayload(run.payload) === 'agentmail' &&
    (!fastAgentParent || agentMailParentAdmissionFailed)
  ) {
    try {
      await sendAgentMailFailureNotification(run, channelProviderError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send email failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (status === RunStatus.Completed) {
    try {
      await maybeSendSlackQuestionChannelInvite(run);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Slack question-channel invite for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (status === RunStatus.Failed && task.linearSessionId) {
    try {
      await sendLinearFailureNotification(run, sanitizedError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to send Linear failure notification for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  if (
    task.workflow === 'pr_conflict_resolve' &&
    (status === RunStatus.Completed || status === RunStatus.Failed)
  ) {
    try {
      await postConflictResolutionComment(run, status, sanitizedError);
    } catch (err) {
      console.error(
        `[finishRun] Failed to post conflict resolution comment for run ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
};

async function maybeRetryFailedStart(input: {
  run: TaskRun;
  status: RunStatus;
  hasFastAgentParent: boolean;
}): Promise<boolean> {
  if (input.status !== RunStatus.Failed || input.hasFastAgentParent) {
    return false;
  }

  try {
    const result = await retryFailedTaskStart({
      sourceRun: input.run,
      actingUserId: input.run.actingUserId,
      trigger: 'automatic',
    });
    return result.success;
  } catch (error) {
    console.error(
      `[finishRun] Failed to schedule automatic startup retry for run ${input.run.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

async function cleanupTerminalRunResources(
  run: TaskRun,
  status: RunStatus,
): Promise<void> {
  if (status === RunStatus.Idle) return;

  try {
    await cleanupSandboxOidcTargetsForTaskRun(run.id);
  } catch (error) {
    console.warn(
      `[finishRun] Failed to clean sandbox OIDC targets for run ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    await revokeTaskRunScopedGitLabTokens(run);
  } catch (error) {
    console.warn(
      `[finishRun] Failed to revoke GitLab scoped tokens for run ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function finalizeGithubPrReviewForExitedRun(
  runId: number,
): Promise<void> {
  try {
    const run = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, runId),
      with: { task: true },
    });

    if (
      run?.task?.workflow !== 'pr_review' ||
      (run.status !== RunStatus.Completed &&
        run.status !== RunStatus.Failed &&
        run.status !== RunStatus.Canceled)
    ) {
      return;
    }

    await cleanupGithubPrReviewArtifacts(run, run.status);
  } catch (error) {
    console.error(
      `[finishRun] Failed to finalize PR review artifacts for run ${runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function maybeEnqueueBrainMemoryForCompletedRun(
  tx: Parameters<typeof maybeEnqueueBrainMemoryEvent>[0],
  runId: number,
): Promise<void> {
  if (isBrainConfigured(Env)) {
    await maybeEnqueueBrainMemoryEvent(tx, runId);
  }
}

async function failPendingEnvironmentSnapshotForRun(
  run: FinishedRun,
): Promise<void> {
  const environmentId = run.payload.environmentId;

  if (!environmentId) {
    return;
  }

  const provider = await resolveComputeProviderTarget(
    run.vendor,
    resolveDefaultComputeProvider,
  );

  await updatePendingEnvironmentSnapshot(db, {
    environmentId,
    provider,
    snapshotId: null,
    snapshotStatus: 'failed',
    snapshotCreatedAt: null,
    snapshotExpiresAt: null,
    ...buildPendingEnvironmentSnapshotMatchForTaskRun(run),
  });
}

async function findTaskPullRequests(
  taskId: string,
): Promise<TaskPullRequest[]> {
  return db.query.taskPullRequests.findMany({
    where: eq(taskPullRequests.taskId, taskId),
    orderBy: [
      asc(taskPullRequests.detectedAt),
      asc(taskPullRequests.createdAt),
    ],
  });
}

async function cleanupGithubPrReviewArtifacts(
  run: FinishedRun,
  status:
    | RunStatus.Completed
    | RunStatus.Failed
    | RunStatus.Canceled
    | RunStatus.Idle,
): Promise<void> {
  let prRows: TaskPullRequest[];

  try {
    prRows = await findTaskPullRequests(run.taskId);
  } catch (error) {
    console.error(
      `[finishRun] Failed to load task_pull_requests for task ${run.taskId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return;
  }

  for (const prRow of prRows) {
    if (
      prRow.sourceControlProvider !== 'github' ||
      !prRow.repository ||
      !prRow.prNumber
    ) {
      continue;
    }

    const [owner, repo] = prRow.repository.split('/');

    if (!owner || !repo) {
      continue;
    }

    const releaseLifecycleLock = await acquireGithubPrReviewLifecycleLock(
      prRow.repository,
      prRow.prNumber,
    );
    if (!releaseLifecycleLock) {
      console.error(
        `[finishRun] Timed out serializing PR review cleanup for ${prRow.repository}#${prRow.prNumber}`,
      );
      continue;
    }

    try {
      releaseLifecycleLock.signal.throwIfAborted();
      let token: string | undefined;
      let checkRunId = prRow.githubCheckRunId;
      let checkAlreadyCompleted = false;
      let checkHeadSha: string | undefined;
      try {
        const currentLinkage = await db.query.taskPullRequests.findFirst({
          where: eq(taskPullRequests.id, prRow.id),
          columns: { githubCheckRunId: true },
        });
        checkRunId = currentLinkage?.githubCheckRunId ?? null;
      } catch (error) {
        console.error(
          `[finishRun] Failed to refresh PR review check linkage for run ${run.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        continue;
      }

      if (!checkRunId) {
        console.log(
          `[finishRun] Skipping PR review cleanup for run ${run.id}; no current check owner is available`,
        );
        continue;
      }

      try {
        releaseLifecycleLock.signal.throwIfAborted();
        token = await createTaskRunGitHubToken(run);
        releaseLifecycleLock.signal.throwIfAborted();
        const { data: checkRun } = await getCheckRun(token, {
          owner,
          repo,
          check_run_id: checkRunId,
          request: { signal: releaseLifecycleLock.signal },
        });
        releaseLifecycleLock.signal.throwIfAborted();
        const owningRunId = Number(
          /^roomote-review:(\d+)$/.exec(checkRun.external_id ?? '')?.[1],
        );

        if (!Number.isFinite(owningRunId) || owningRunId !== run.id) {
          console.log(
            `[finishRun] Skipping PR review cleanup for run ${run.id}; check ${checkRunId} belongs to ${Number.isFinite(owningRunId) ? `run ${owningRunId}` : 'an unknown run'}`,
          );
          continue;
        }

        checkAlreadyCompleted = checkRun.status === 'completed';
        checkHeadSha = checkRun.head_sha;
      } catch (error) {
        console.error(
          `[finishRun] Failed to verify PR review check ownership for run ${run.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        continue;
      }

      if (prRow.githubReactionId) {
        try {
          releaseLifecycleLock.signal.throwIfAborted();
          token ??= await createTaskRunGitHubToken(run);

          await deleteReaction(token, {
            reaction_id: prRow.githubReactionId,
            owner,
            repo,
            issue_number: prRow.prNumber,
            request: { signal: releaseLifecycleLock.signal },
          });
          releaseLifecycleLock.signal.throwIfAborted();

          await db
            .update(taskPullRequests)
            .set({ githubReactionId: null, updatedAt: new Date() })
            .where(eq(taskPullRequests.id, prRow.id));
        } catch (error) {
          console.error(
            `[finishRun] Failed to delete reaction for run ${run.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      if (status !== RunStatus.Idle) {
        let reviewSummary: {
          finalized: boolean;
          body?: string;
          fetchFailed?: boolean;
          commentId?: number;
        } = { finalized: false };
        let summaryUnreadable = false;

        try {
          releaseLifecycleLock.signal.throwIfAborted();
          token = await createTaskRunGitHubToken(run);
          releaseLifecycleLock.signal.throwIfAborted();
          const outcome =
            status === RunStatus.Completed
              ? 'completed'
              : status === RunStatus.Failed
                ? 'failed'
                : 'canceled';
          const terminalStatus = buildTerminalReviewStatus({
            outcome,
            taskUrl: await getTaskSessionUrl({
              taskId: run.taskId,
              utm: {
                source: 'github-comment',
                medium: 'link',
                campaign: 'github.pr.review',
              },
            }),
          });

          reviewSummary = await finalizeGithubPrReviewComment({
            gitHubToken: token,
            owner,
            repo,
            prNumber: prRow.prNumber,
            commentId: prRow.githubReviewCommentId,
            terminalStatus,
            signal: releaseLifecycleLock.signal,
          });
          releaseLifecycleLock.signal.throwIfAborted();

          if (
            reviewSummary.fetchFailed &&
            status === RunStatus.Completed &&
            reviewSummary.commentId
          ) {
            const read = await readReviewSummaryWithRetry({
              token,
              owner,
              repo,
              commentId: reviewSummary.commentId,
              runId: run.id,
              signal: releaseLifecycleLock.signal,
            });
            if (read.outcome === 'read') {
              reviewSummary = { finalized: false, body: read.body };
            } else if (read.outcome === 'unreadable') {
              summaryUnreadable = true;
            }
          }

          if (reviewSummary.finalized) {
            console.log(
              `[finishRun] Finalized stale PR review summary comment for run ${run.id} on ${prRow.repository}#${prRow.prNumber}`,
            );
          }
        } catch (error) {
          console.error(
            `[finishRun] Failed to finalize PR review summary comment for run ${run.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }

        if (checkRunId && !checkAlreadyCompleted) {
          try {
            releaseLifecycleLock.signal.throwIfAborted();
            token ??= await createTaskRunGitHubToken(run);
            const checkResult: {
              conclusion: 'success' | 'failure' | 'cancelled' | 'neutral';
              title: string;
              summary: string;
            } = summaryUnreadable
              ? {
                  conclusion: 'neutral',
                  title: 'Roomote review result could not be read',
                  summary:
                    'The review finished, but GitHub did not return the review summary comment while this check was being finalized. Open the Roomote summary comment on the pull request for the result.',
                }
              : getGithubPrReviewCheckResult({
                  runStatus: status,
                  reviewSummaryBody: reviewSummary.body,
                  safetyNetFinalized: reviewSummary.finalized,
                  expectedHeadSha:
                    'latestObservedHeadSha' in run.payload &&
                    typeof run.payload.latestObservedHeadSha === 'string'
                      ? run.payload.latestObservedHeadSha
                      : 'headSha' in run.payload &&
                          typeof run.payload.headSha === 'string'
                        ? run.payload.headSha
                        : checkHeadSha,
                });
            if (summaryUnreadable) {
              console.error(
                `[finishRun] Completing PR review check for run ${run.id} on ${prRow.repository}#${prRow.prNumber} as neutral: the review summary comment could not be read`,
              );
            }
            const taskUrl = getTaskUrl({
              taskId: run.taskId,
              utm: {
                source: 'github-check',
                medium: 'link',
                campaign: 'github.pr.review',
              },
            });

            releaseLifecycleLock.signal.throwIfAborted();
            await updateCheckRun(token, {
              owner,
              repo,
              check_run_id: checkRunId,
              status: 'completed',
              conclusion: checkResult.conclusion,
              completed_at: new Date().toISOString(),
              details_url: taskUrl,
              output: {
                title: checkResult.title,
                summary: `${checkResult.summary} [Open the task](${taskUrl}).`,
              },
              request: { signal: releaseLifecycleLock.signal },
            });
          } catch (error) {
            console.error(
              `[finishRun] Failed to complete PR review check for run ${run.id}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
    } catch (error) {
      console.error(
        `[finishRun] Aborted PR review cleanup for run ${run.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      await releaseLifecycleLock();
    }
  }
}

const REVIEW_SUMMARY_READ_ATTEMPTS = 3;
const REVIEW_SUMMARY_READ_BASE_DELAY_MS = 500;

async function readReviewSummaryWithRetry(input: {
  token: string;
  owner: string;
  repo: string;
  commentId: number;
  runId: number;
  signal: AbortSignal;
}): Promise<
  | { outcome: 'read'; body: string }
  | { outcome: 'missing' }
  | { outcome: 'unreadable' }
> {
  for (let attempt = 1; attempt <= REVIEW_SUMMARY_READ_ATTEMPTS; attempt++) {
    input.signal.throwIfAborted();
    try {
      const { data } = await fetchIssueCommentWithToken(input.token, {
        owner: input.owner,
        repo: input.repo,
        comment_id: input.commentId,
        request: { signal: input.signal },
      });
      return data.body
        ? { outcome: 'read', body: data.body }
        : { outcome: 'missing' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingCommentError(error)) {
        console.error(
          `[finishRun] Review summary comment ${input.commentId} for run ${input.runId} no longer exists: ${message}`,
        );
        return { outcome: 'missing' };
      }
      if (input.signal.aborted || attempt === REVIEW_SUMMARY_READ_ATTEMPTS) {
        console.error(
          `[finishRun] Review summary comment ${input.commentId} for run ${input.runId} could not be read after ${attempt} attempt(s): ${message}`,
        );
        return { outcome: 'unreadable' };
      }
      const delayMs = REVIEW_SUMMARY_READ_BASE_DELAY_MS * 2 ** (attempt - 1);
      console.warn(
        `[finishRun] Review summary comment ${input.commentId} for run ${input.runId} read attempt ${attempt}/${REVIEW_SUMMARY_READ_ATTEMPTS} failed; retrying in ${delayMs}ms: ${message}`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return { outcome: 'unreadable' };
}

function isMissingCommentError(error: unknown): boolean {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? (error as { status?: unknown }).status
      : undefined;
  return status === 404 || status === 410;
}

function getRuntimeTaskId(run: TaskRun): string | null {
  if (
    !run.result ||
    typeof run.result !== 'object' ||
    Array.isArray(run.result)
  ) {
    return null;
  }

  const result = run.result as Record<string, unknown>;

  return typeof result.runtimeTaskId === 'string' ? result.runtimeTaskId : null;
}

function hasReachedTaskRuntime(run: TaskRun): boolean {
  return (
    getRuntimeTaskId(run) !== null ||
    run.runtimeTaskStartedAt != null ||
    run.firstAssistantOutputAt != null
  );
}

async function sendTeamsFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const provider =
    await createTeamsCommunicationProviderFromRuntimeCredentials();

  if (!provider) {
    console.warn(
      `[finishRun] Teams bot credentials are not configured, skipping Teams failure notification for run ${run.id}`,
    );
    return;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);
  const serviceUrl = getCommunicationServiceUrlFromTaskPayload(run.payload);

  if (!channelId || !serviceUrl) {
    console.warn(
      `[finishRun] Missing Teams conversation metadata for run ${run.id}, skipping Teams failure notification`,
    );
    return;
  }

  const threadId = getCommunicationThreadIdFromTaskPayload(run.payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(run.payload);
  const replyToMessageId = threadId ?? messageId;
  const failureText = hasReachedTaskRuntime(run)
    ? TASK_RUNTIME_FAILURE_TEXT
    : TASK_STARTUP_FAILURE_TEXT;
  const taskUrl = getTaskUrl({
    taskId: run.taskId,
    utm: { campaign: run.payloadKind, source: 'teams' },
  });
  const text = [
    failureText,
    error ? `**Error details:** ${error}` : null,
    taskUrl ? formatMarkdownLink('Open the task', taskUrl) : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');

  await provider.postMessage({
    channelId,
    serviceUrl,
    ...(threadId ? { threadId } : {}),
    ...(replyToMessageId ? { replyToMessageId } : {}),
    text,
    textFormat: 'markdown',
  });

  console.log(`[finishRun] Sent Teams failure notification for run ${run.id}`);
}

async function createDiscordCommunicationProviderFromRuntimeCredentials(): Promise<DiscordCommunicationProvider | null> {
  const { botToken, applicationId } = await resolveDiscordRuntimeCredentials();
  if (!botToken) {
    return null;
  }
  return new DiscordCommunicationProvider({
    botToken,
    ...(applicationId ? { applicationId } : {}),
  });
}

async function sendTelegramFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const provider =
    await createTelegramCommunicationProviderFromRuntimeCredentials();
  if (!provider) {
    console.warn(
      `[finishRun] Telegram bot credentials are not configured, skipping Telegram failure notification for run ${run.id}`,
    );
    return;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);
  if (!channelId) {
    console.warn(
      `[finishRun] Missing Telegram channel metadata for run ${run.id}, skipping Telegram failure notification`,
    );
    return;
  }

  const threadId = getCommunicationThreadIdFromTaskPayload(run.payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(run.payload);
  const failureText = hasReachedTaskRuntime(run)
    ? TASK_RUNTIME_FAILURE_TEXT
    : TASK_STARTUP_FAILURE_TEXT;
  const taskUrl = getTaskUrl({
    taskId: run.taskId,
    utm: { campaign: run.payloadKind, source: 'telegram' },
  });
  const text = [
    failureText,
    error ? `**Error details:** ${error}` : null,
    taskUrl ? formatMarkdownLink('Open the task', taskUrl) : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');

  await provider.postMessage({
    channelId,
    ...(threadId ? { threadId } : {}),
    ...(!threadId && messageId ? { replyToMessageId: messageId } : {}),
    text,
    textFormat: 'markdown',
  });

  console.log(
    `[finishRun] Sent Telegram failure notification for run ${run.id}`,
  );
}

async function sendAgentMailFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const provider =
    await createAgentMailCommunicationProviderFromRuntimeCredentials();
  if (!provider) {
    console.warn(
      `[finishRun] AgentMail credentials are not configured, skipping email failure notification for run ${run.id}`,
    );
    return;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);
  const conversationId = getCommunicationThreadIdFromTaskPayload(run.payload);
  if (!channelId || !conversationId) {
    console.warn(
      `[finishRun] Missing email conversation metadata for run ${run.id}, skipping email failure notification`,
    );
    return;
  }

  const failureText = hasReachedTaskRuntime(run)
    ? TASK_RUNTIME_FAILURE_TEXT
    : TASK_STARTUP_FAILURE_TEXT;
  const taskUrl = getTaskUrl({
    taskId: run.taskId,
    utm: { campaign: run.payloadKind, source: 'agentmail' },
  });
  const text = [
    failureText,
    error ? `**Error details:** ${error}` : null,
    taskUrl ? formatMarkdownLink('Open the task', taskUrl) : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');

  await provider.postMessage({
    channelId,
    threadId: conversationId,
    text,
    textFormat: 'markdown',
    idempotencyKey: `agentmail:${conversationId}:finish-run:${run.id}`,
  });

  console.log(`[finishRun] Sent email failure notification for run ${run.id}`);
}

async function sendDiscordFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const provider =
    await createDiscordCommunicationProviderFromRuntimeCredentials();
  if (!provider) {
    console.warn(
      `[finishRun] Discord bot credentials are not configured, skipping Discord failure notification for run ${run.id}`,
    );
    return;
  }

  const channelId = getCommunicationChannelFromTaskPayload(run.payload);
  if (!channelId) {
    console.warn(
      `[finishRun] Missing Discord channel metadata for run ${run.id}, skipping Discord failure notification`,
    );
    return;
  }

  const threadId = getCommunicationThreadIdFromTaskPayload(run.payload);
  const messageId = getCommunicationMessageIdFromTaskPayload(run.payload);
  const failureText = hasReachedTaskRuntime(run)
    ? TASK_RUNTIME_FAILURE_TEXT
    : TASK_STARTUP_FAILURE_TEXT;
  const taskUrl = getTaskUrl({
    taskId: run.taskId,
    utm: { campaign: run.payloadKind, source: 'discord' },
  });
  const text = [
    failureText,
    error ? `**Error details:** ${error}` : null,
    taskUrl ? formatMarkdownLink('Open the task', taskUrl) : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');

  await provider.postMessage({
    channelId,
    ...(threadId ? { threadId } : {}),
    ...(!threadId && messageId ? { replyToMessageId: messageId } : {}),
    text,
    textFormat: 'markdown',
  });

  console.log(
    `[finishRun] Sent Discord failure notification for run ${run.id}`,
  );
}

async function sendSlackFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const task = run.task;
  const escapedError = error ? escapeSlackMrkdwnText(error) : undefined;
  const runtimeAlreadyStarted = hasReachedTaskRuntime(run);
  const slackInstallation = await db.query.slackInstallations.findFirst({
    where: and(eq(slackInstallations.isActive, true)),
  });

  if (!slackInstallation) {
    console.warn(
      `[finishRun] No active Slack installation, skipping Slack notification`,
    );
    return;
  }

  const { channel, threadTs, route } = await resolveSlackTaskRunRouting(run);

  if (!channel) {
    console.warn(
      `[finishRun] No channel found for run ${run.id}, skipping Slack notification`,
    );
    return;
  }

  const isSetupOnboarding = route.kind === 'setup-onboarding';

  const slack = new SlackNotifier(slackInstallation.botAccessToken);
  const taskUrl = isSetupOnboarding
    ? buildSlackWebPathUrl(route.webPath, 'setup.onboarding.failed')
    : getTaskUrl({
        taskId: run.taskId,
        utm: { campaign: run.payloadKind, source: 'slack' },
      });

  const slackStartedMessageTs = await getSlackStartedMessageTs(run.id);

  if (!isSetupOnboarding) {
    const threadReplyTs = threadTs ?? task.slackThreadTs!;
    const retryableFailureText = runtimeAlreadyStarted
      ? SLACK_RUNTIME_FAILURE_TEXT
      : SLACK_STARTUP_FAILURE_TEXT;
    const restartFailureText =
      "I ran into a hiccup and couldn't get started. Please send a fresh Slack message and I'll give it another shot.";
    const failureDetails = escapedError
      ? `\n\n*Error details:* ${escapedError}`
      : '';

    const failureMessage = {
      text:
        run.payloadKind === TaskPayloadKind.SlackAppMention
          ? `${retryableFailureText}${failureDetails}`
          : `${restartFailureText}${failureDetails}`,
    };

    const shouldUpdateStartedMessage =
      slackStartedMessageTs != null && !runtimeAlreadyStarted;

    const updatedExistingStatus =
      shouldUpdateStartedMessage &&
      (await slack.updateMessage({
        channel,
        ts: slackStartedMessageTs,
        message: failureMessage,
      }));

    if (!updatedExistingStatus) {
      await slack.postMessage({
        channel,
        thread_ts: threadReplyTs,
        ...failureMessage,
      });
    }

    console.log(
      `[finishRun] Sent Slack failure notification for run ${run.id}`,
    );
    return;
  }

  const messageTs = await slack.postMessage({
    channel,
    thread_ts: threadTs ?? task.slackThreadTs!,
    text: [
      'I ran into an issue when setting things up.',
      escapedError ? `*Error details:* ${escapedError}` : null,
      `<${taskUrl}|Continue on the web app> to fix it.`,
    ]
      .filter((part): part is string => part !== null)
      .join('\n\n'),
    unfurl_links: false,
    unfurl_media: false,
  });

  const failureSubject = run.actingUserId
    ? await findSlackConversationSubjectByUserId({
        userId: run.actingUserId,
        slackTeamId: slackInstallation.teamId,
      })
    : null;

  if (failureSubject && messageTs) {
    await recordSlackConversationMessageBestEffort({
      logContext: 'finishRun.setupFailure',
      ...failureSubject,
      slackChannelId: channel,
      conversationKind: 'thread',
      threadTs: threadTs ?? task.slackThreadTs!,
      messageTs,
      direction: 'outbound',
      authorKind: 'roomote',
      source: 'setup_failure',
      text: `I ran into an issue when setting things up. ${taskUrl}`,
      taskId: run.taskId,
      runId: run.id,
    });
  }

  console.log(`[finishRun] Sent Slack failure notification for run ${run.id}`);
}

function formatSlackChannelSuggestionList(
  channels: Array<{ id: string }>,
): string {
  const mentions = channels.map((channel) => `<#${channel.id}>`);

  if (mentions.length === 0) {
    return '';
  }

  if (mentions.length === 1) {
    return mentions[0]!;
  }

  if (mentions.length === 2) {
    return `${mentions[0]} or ${mentions[1]}`;
  }

  return `${mentions.slice(0, -1).join(', ')}, or ${mentions.at(-1)}`;
}

function buildSlackQuestionChannelInviteMessage(
  channels: Array<{ id: string }>,
): string {
  const settingsUrl = buildManagerSlackSettingsUrl();
  const lines = [
    "You've finished a couple of real tasks. The next useful step is a shared manager channel for Roomote asks and summaries.",
    'Create or reuse `#roomote-managers`, invite me there, then set it as your Manager Channel in Automations.',
  ];

  const formattedChannelList = formatSlackChannelSuggestionList(channels);

  if (formattedChannelList) {
    lines.push(`Perhaps ${formattedChannelList}?`);
  }

  lines.push(`<${settingsUrl}|Open automations settings>.`);

  return lines.join('\n');
}

function buildSlackQuestionChannelInviteClaimKey(params: {
  slackInstallationId: string;
  taskId: string;
}): string {
  return `slack:question-channel-invite:${params.slackInstallationId}:${params.taskId}`;
}

const SLACK_ONBOARDING_STAGE = {
  AwaitingTaskMilestone: 'awaiting_task_milestone',
  Done: 'done',
} as const;

async function maybeSendSlackQuestionChannelInvite(
  run: FinishedRun,
): Promise<void> {
  const task = run.task;
  const invitedUserId = run.actingUserId;

  if (
    !invitedUserId ||
    !task.requestedWorkKind ||
    task.requestedWorkKind === 'unknown'
  ) {
    return;
  }

  const deployment = await db.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: {
      slackOnboardingStage: true,
    },
  });

  if (
    deployment?.slackOnboardingStage !==
    SLACK_ONBOARDING_STAGE.AwaitingTaskMilestone
  ) {
    return;
  }

  const slackInstallation = await db.query.slackInstallations.findFirst({
    where: and(
      eq(slackInstallations.isActive, true),
      eq(slackInstallations.installedByUserId, invitedUserId),
    ),
    columns: {
      id: true,
      teamId: true,
      botAccessToken: true,
      updatedAt: true,
    },
    with: {
      joinedChannels: {
        columns: {
          channelId: true,
        },
      },
    },
  });

  if (!slackInstallation || slackInstallation.joinedChannels.length > 0) {
    return;
  }

  const slackUserMapping = await db.query.slackUserMappings.findFirst({
    where: and(
      eq(slackUserMappings.userId, invitedUserId),
      eq(slackUserMappings.slackTeamId, slackInstallation.teamId),
    ),
    columns: {
      slackUserId: true,
      updatedAt: true,
    },
  });

  if (!slackUserMapping) {
    return;
  }

  const inviteEligibilityStartAt =
    slackUserMapping.updatedAt > slackInstallation.updatedAt
      ? slackUserMapping.updatedAt
      : slackInstallation.updatedAt;

  const completedTaskRows = await db
    .select({
      taskId: tasks.id,
      requestedWorkKind: tasks.requestedWorkKind,
      completedAt: taskRuns.completedAt,
    })
    .from(tasks)
    .innerJoin(taskRuns, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        eq(tasks.initiatorUserId, invitedUserId),
        eq(tasks.state, 'completed'),
        eq(taskRuns.status, RunStatus.Completed),
        isNotNull(taskRuns.completedAt),
      ),
    );

  const completedEligibleTaskCount = new Set(
    completedTaskRows
      .filter(
        (row) =>
          row.requestedWorkKind &&
          row.requestedWorkKind !== 'unknown' &&
          row.completedAt &&
          row.completedAt >= inviteEligibilityStartAt,
      )
      .map((row) => row.taskId),
  ).size;

  if (completedEligibleTaskCount !== 2) {
    return;
  }

  const slack = new SlackNotifier(slackInstallation.botAccessToken);
  const dmChannelId = await slack.openConversation(
    slackUserMapping.slackUserId,
  );

  if (!dmChannelId) {
    return;
  }

  const publicChannels = await slack.listPublicChannels();
  const suggestedChannels = await suggestSlackQuestionChannels({
    userId: invitedUserId,
    taskId: run.taskId,
    channels: publicChannels,
  });
  const redis = getRedis();
  const claimKey = buildSlackQuestionChannelInviteClaimKey({
    slackInstallationId: slackInstallation.id,
    taskId: run.taskId,
  });
  const claim = await redis.set(claimKey, '1', 'EX', 30 * 24 * 60 * 60, 'NX');

  if (claim !== 'OK') {
    return;
  }

  const messageTs = await slack.postMessage({
    channel: dmChannelId,
    text: buildSlackQuestionChannelInviteMessage(suggestedChannels),
  });

  if (!messageTs) {
    await redis.del(claimKey);
    console.warn(
      `[finishRun] Failed to send Slack question-channel invite DM for run ${run.id}`,
    );
    return;
  }

  await recordSlackConversationMessageBestEffort({
    logContext: 'finishRun.questionChannelInvite',
    subjectUserId: invitedUserId,
    slackTeamId: slackInstallation.teamId,
    subjectSlackUserId: slackUserMapping.slackUserId,
    slackChannelId: dmChannelId,
    conversationKind: 'dm',
    messageTs,
    direction: 'outbound',
    authorKind: 'roomote',
    source: 'question_channel_invite',
    text: buildSlackQuestionChannelInviteMessage(suggestedChannels),
    taskId: run.taskId,
    runId: run.id,
  });

  await db
    .update(deploymentSettings)
    .set({
      slackOnboardingStage: SLACK_ONBOARDING_STAGE.Done,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
        eq(
          deploymentSettings.slackOnboardingStage,
          SLACK_ONBOARDING_STAGE.AwaitingTaskMilestone,
        ),
      ),
    );
}

function buildSlackWebPathUrl(webPath: string, campaign: string): string {
  return buildCommunicationWebPathUrl(webPath, 'slack', campaign);
}

function buildCommunicationWebPathUrl(
  webPath: string,
  source: 'slack' | 'discord',
  campaign: string,
): string {
  const url = new URL(
    webPath,
    process.env.R_APP_URL || DEFAULT_LOCAL_R_APP_URL,
  );

  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', 'link');
  url.searchParams.set('utm_campaign', campaign);

  return url.toString();
}

async function sendLinearFailureNotification(
  run: FinishedRun,
  error?: string,
): Promise<void> {
  const connection = await findLinearDeploymentMcpConnection();
  if (!connection) {
    console.warn(
      `[finishRun] No active Linear MCP connection, skipping Linear notification`,
    );
    return;
  }

  const accessToken = await getValidAccessToken(
    connection.id,
    'https://mcp.linear.app/mcp',
  );

  if (!accessToken) {
    console.warn(
      `[finishRun] Could not obtain valid Linear access token, skipping Linear notification`,
    );
    return;
  }

  const client = new LinearClient(accessToken);
  const errorMessage = error ?? 'Task failed with an unknown error.';

  await client.emitError(run.task.linearSessionId!, errorMessage);

  console.log(`[finishRun] Sent Linear failure notification for run ${run.id}`);
}

async function postConflictResolutionComment(
  run: FinishedRun,
  status: RunStatus.Completed | RunStatus.Failed,
  error?: string,
): Promise<void> {
  const prRows = await findTaskPullRequests(run.taskId);
  const prRow = prRows.find(
    (row) =>
      row.sourceControlProvider === 'github' && row.repository && row.prNumber,
  );

  if (!prRow?.repository || !prRow.prNumber) {
    console.warn(
      `[finishRun] Skipping conflict resolution comment for run ${run.id}: no linked GitHub pull request row`,
    );
    return;
  }

  console.log(
    `[finishRun] postConflictResolutionComment called for run ${run.id} (status=${status}, repo=${prRow.repository}, pr=${prRow.prNumber})`,
  );

  const token = await createTaskRunGitHubToken(run);
  const [owner, repo] = prRow.repository.split('/');

  if (!owner || !repo) {
    console.warn(
      `[finishRun] Skipping conflict resolution comment: malformed repository (${prRow.repository})`,
    );

    return;
  }

  const persistedSummary = readConflictResolutionSummary(run.result);

  const fallbackCompletionText = persistedSummary
    ? null
    : await getPersistedConflictResolutionCompletion(run.id);

  const parsedSummary =
    persistedSummary ??
    (fallbackCompletionText
      ? parseConflictResolutionSummary(fallbackCompletionText)
      : null);

  if (status === RunStatus.Completed) {
    await createIssueComment(token, {
      owner,
      repo,
      issue_number: prRow.prNumber,
      body: parsedSummary
        ? formatConflictResolutionSuccessComment(parsedSummary)
        : 'Resolved merge conflicts on this PR.',
    });
  } else {
    await createIssueComment(token, {
      owner,
      repo,
      issue_number: prRow.prNumber,
      body: formatConflictResolutionFailureComment(
        error || 'The automated resolution encountered an error.',
      ),
    });
  }

  console.log(
    `[finishRun] Posted conflict resolution ${status} comment for run ${run.id} on ${prRow.repository}#${prRow.prNumber}`,
  );
}
