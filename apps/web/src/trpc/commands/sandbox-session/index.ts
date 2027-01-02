import {
  TaskModelSelectionError,
  applyTaskModelSelectionToRun,
  canRetryFailedStart,
  countFailedStartRetries,
  FAILED_START_AUTO_RETRY_MAX_RETRIES,
} from '@roomote/cloud-agents/server';
import {
  REASONING_EFFORT_VALUES,
  TASK_MODEL_OVERRIDE_ROLES,
  type PrReviewActionOfferStatus,
  RunStatus,
  TaskPayloadKind,
  activeRunStatuses,
  getCommunicationChannelFromTaskPayload,
  getCommunicationProviderFromTaskPayload,
  getEnvironmentDefinitionIdFromPayload,
  getFastAgentParentFromPayload,
  isBootingRunStatus,
  isExitedRunStatus,
  resolveSourceControlProviderFromPayload,
  taskToolDispatchPayloadSchema,
} from '@roomote/types';
import { createRunToken } from '@roomote/auth';
import {
  clearLatestUserMessageForReplyQuoteIfId,
  setLatestUserMessageForReplyQuote,
  trackLatestUserMessageForReplyQuote,
} from '@roomote/communication/messages';
import {
  and,
  compareAndSetTrustedRunActingUser,
  db,
  environments,
  eq,
  inArray,
  isNotNull,
  getCanonicalPrReviewAction,
  not,
  resolveEffectivePreviewRuntimeConfig,
  retireCanonicalPrReviewActionsForDestinationKey,
  taskMessages,
  taskRuns,
  tasks,
  touchTaskActivity,
} from '@roomote/db/server';
import { httpBatchLink, TRPCClientError } from '@trpc/client';
import { TRPCError } from '@trpc/server';
import { createSandboxServerRpcClient } from '@roomote/sdk/sandbox-router';
import {
  getTaskPrReviewOfferStatus,
  updateTaskPrReviewOfferStatus,
} from '@roomote/sdk/server';
import superjson from 'superjson';
import { z } from 'zod';

import type { UserAuthSuccess } from '@/types';
import { Env } from '@/lib/server';

import { type TaskRunDetail, findActiveSuccessorTaskRun } from '@/lib/server';
import { getTaskRunVisiblePrompt } from '@/lib';
import {
  claimOutOfBandContextForPrompt,
  releaseOutOfBandContext,
  withOutOfBandContext,
} from '@/lib/server/out-of-band-context';
import { getUserDisplayName } from '@/lib/user-display-name';
import { handleWebPrReviewAction } from '@/lib/server/pr-review-actions';

import { restoreSnapshotResumeVisiblePromptFields } from '../snapshot-visible-prompt';
import {
  resolveTaskByIdAccessCommand,
  type TaskByIdAccessResult,
} from '../tasks/by-id';

import {
  getSessionState,
  shouldExposeOnboardingEnvironment,
  shouldPollForFirstHarnessMessage,
} from './session-state';

const SANDBOX_PROMPT_TOKEN_TIMEOUT_MS = 15 * 60 * 1000;
const SANDBOX_PROMPT_TIMEOUT_MS = 30_000;
const SANDBOX_RPC_HEALTHCHECK_TIMEOUT_MS = 5_000;

export function shouldPollForAutomaticFailedStartRetry(input: {
  sessionState: string;
  canRetryFailedStart: boolean;
  failedStartRetryCount: number;
  hasFastAgentParent: boolean;
}): boolean {
  return (
    input.sessionState === 'boot-failed' &&
    input.canRetryFailedStart &&
    !input.hasFastAgentParent &&
    input.failedStartRetryCount < FAILED_START_AUTO_RETRY_MAX_RETRIES
  );
}
const requestUserInputAnswersSchema = z.record(
  z.string(),
  z.object({
    answers: z.array(z.string()),
  }),
);

function getAuthenticatedPromptUserName(
  auth: Pick<UserAuthSuccess, 'name' | 'primaryEmail'>,
): string | undefined {
  return (
    getUserDisplayName({
      name: auth.name,
      email: auth.primaryEmail,
    }) ?? undefined
  );
}

async function assertSandboxRpcEndpointReachable(sandboxServerUrl: string) {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    SANDBOX_RPC_HEALTHCHECK_TIMEOUT_MS,
  );

  try {
    const response = await fetch(`${sandboxServerUrl}/trpc`, {
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') ?? '';

    if (!contentType.includes('application/json')) {
      throw new Error(
        `Sandbox RPC endpoint returned ${contentType || 'unknown content type'}`,
      );
    }
  } catch (error) {
    throw new TRPCError({
      code: 'CONFLICT',
      message:
        'The task is no longer connected to a live sandbox. Refresh the page or start a new task.',
      cause: error,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function retireTaskPrReviewOffersAfterReply(taskId: string) {
  try {
    const retiredDeliveryIds =
      await retireCanonicalPrReviewActionsForDestinationKey({
        destinationKind: 'task',
        destinationKey: taskId,
      });
    await updateTaskPrReviewOfferStatus({
      taskId,
      deliveryIds: retiredDeliveryIds,
      status: 'dismissed',
    });
  } catch (error) {
    console.warn(
      `[sendSandboxPromptCommand] Failed to retire PR review offers for task ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export const sendSandboxPromptInputSchema = z
  .object({
    taskId: z.string(),
    prompt: z.string().optional(),
    taskTool: taskToolDispatchPayloadSchema.optional(),
    images: z.array(z.string()).optional(),
    source: z.string().optional(),
    clientMessageId: z.string().optional(),
    userImageUrl: z.string().optional(),
    autoSteerWhenQueued: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    const hasPrompt =
      typeof data.prompt === 'string' && data.prompt.trim().length > 0;
    const hasImages = (data.images?.length ?? 0) > 0;

    if (data.taskTool && (data.prompt !== undefined || hasImages)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Task Tool dispatch must use only the structured taskTool payload',
        path: ['taskTool'],
      });
    }

    if (!data.taskTool && !hasPrompt && !hasImages) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Either prompt text, a Task Tool action, or images must be provided',
        path: ['prompt'],
      });
    }
  });

export const answerSandboxUserInputRequestInputSchema = z.object({
  taskId: z.string(),
  requestId: z.string().min(1),
  answers: requestUserInputAnswersSchema,
});

export const handlePrReviewNotificationActionInputSchema = z.object({
  deliveryId: z.guid(),
  choice: z.enum(['yes', 'auto', 'dismiss']),
});

export async function handlePrReviewNotificationActionCommand(
  auth: UserAuthSuccess,
  input: z.input<typeof handlePrReviewNotificationActionInputSchema>,
): Promise<{ status: PrReviewActionOfferStatus }> {
  const parsed = handlePrReviewNotificationActionInputSchema.parse(input);
  const pendingAction = await getCanonicalPrReviewAction(parsed.deliveryId);
  if (!pendingAction?.taskId || pendingAction.destinationKind !== 'task') {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Review action not found.',
    });
  }
  const taskId = pendingAction.taskId;
  const taskAccess = await resolveTaskByIdAccessCommand(auth, { taskId });
  if (taskAccess.kind !== 'resolved') {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found.' });
  }

  return handleWebPrReviewAction({
    deliveryId: parsed.deliveryId,
    choice: parsed.choice,
    actingUserId: auth.userId,
    expectedDestinationKind: 'task',
    expectedDestinationKey: taskId,
    getOfferStatus: () =>
      getTaskPrReviewOfferStatus({
        taskId,
        deliveryId: parsed.deliveryId,
      }),
    updateOfferStatus: (status) =>
      updateTaskPrReviewOfferStatus({
        taskId,
        deliveryIds: [parsed.deliveryId],
        status,
      }),
  });
}

async function syncActingUserIdBeforeSandboxDelivery({
  runId,
  currentActingUserId,
  nextActingUserId,
}: {
  runId: number;
  currentActingUserId: string | null;
  nextActingUserId: string;
}): Promise<boolean> {
  if (currentActingUserId === nextActingUserId) {
    return false;
  }

  return await compareAndSetTrustedRunActingUser({
    runId,
    expectedUserId: currentActingUserId,
    nextUserId: nextActingUserId,
  });
}

async function restoreActingUserIdAfterFailedSandboxDelivery({
  runId,
  previousActingUserId,
  attemptedActingUserId,
}: {
  runId: number;
  previousActingUserId: string | null;
  attemptedActingUserId: string;
}): Promise<void> {
  try {
    await compareAndSetTrustedRunActingUser({
      runId,
      expectedUserId: attemptedActingUserId,
      nextUserId: previousActingUserId,
    });
  } catch (error) {
    console.error(
      `Failed to roll back actingUserId after sandbox delivery failed for run ${runId} ` +
        `(attempted=${attemptedActingUserId}, previous=${previousActingUserId ?? 'null'}):`,
      error,
    );
  }
}

export async function saveDraftPromptCommand(
  auth: UserAuthSuccess,
  input: { runId: number; draftPrompt: string },
) {
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, input.runId),
    columns: { taskId: true },
  });

  if (run) {
    const access = await resolveTaskByIdAccessCommand(auth, {
      taskId: run.taskId,
    });
    if (access.kind !== 'resolved') {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
    }
    await db
      .update(tasks)
      .set({ draftPrompt: input.draftPrompt || null })
      .where(eq(tasks.id, run.taskId));
  }

  return { success: true };
}

export async function sendSandboxPromptCommand(
  auth: UserAuthSuccess,
  input: z.input<typeof sendSandboxPromptInputSchema>,
) {
  const parsed = sendSandboxPromptInputSchema.parse(input);
  const { taskRun } = await getResolvedSandboxTaskRunByTaskId(auth, {
    taskId: parsed.taskId,
  });
  if (!taskRun.sandboxServerUrl) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: "The task hasn't started yet. Try again in a few seconds.",
    });
  }

  await assertSandboxRpcEndpointReachable(taskRun.sandboxServerUrl);

  const authToken = await createRunToken({
    runId: taskRun.id,
    userId: auth.userId,
    timeoutMs: SANDBOX_PROMPT_TOKEN_TIMEOUT_MS,
  });

  const outOfBandContext =
    typeof parsed.prompt === 'string' && parsed.prompt.trim().length > 0
      ? await claimOutOfBandContextForPrompt(parsed.taskId)
      : null;

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    SANDBOX_PROMPT_TIMEOUT_MS,
  );

  const previousActingUserId = taskRun.actingUserId;
  const requiresActorHandoff = previousActingUserId !== auth.userId;
  const promptUserName = getAuthenticatedPromptUserName(auth);
  const communicationProvider = getCommunicationProviderFromTaskPayload(
    taskRun.payload,
  );
  const replyQuoteProvider =
    communicationProvider === 'discord' || communicationProvider === 'telegram'
      ? communicationProvider
      : null;
  const shouldTrackCommunicationReplyQuote =
    parsed.source === 'web' &&
    typeof parsed.prompt === 'string' &&
    parsed.prompt.trim().length > 0 &&
    replyQuoteProvider !== null &&
    Boolean(getCommunicationChannelFromTaskPayload(taskRun.payload));
  let didSwitchActingUser = false;
  let communicationReplyQuoteId: string | null = null;

  try {
    await touchTaskActivity(db, parsed.taskId);

    didSwitchActingUser = await syncActingUserIdBeforeSandboxDelivery({
      runId: taskRun.id,
      currentActingUserId: previousActingUserId,
      nextActingUserId: auth.userId,
    });

    const client = createSandboxServerRpcClient({
      links: [
        httpBatchLink({
          url: `${taskRun.sandboxServerUrl}/trpc`,
          transformer: superjson,
          headers: () => ({ Authorization: `Bearer ${authToken}` }),
          fetch: (url, init) =>
            fetch(url, { ...init, signal: controller.signal }),
        }),
      ],
    });

    if (
      shouldTrackCommunicationReplyQuote &&
      replyQuoteProvider &&
      typeof parsed.prompt === 'string'
    ) {
      try {
        const quote = await setLatestUserMessageForReplyQuote(
          replyQuoteProvider,
          taskRun.id,
          {
            text: parsed.prompt,
            userName: promptUserName ?? 'Someone',
          },
        );
        communicationReplyQuoteId = quote.id;
      } catch (error) {
        console.warn(
          `[sendSandboxPromptCommand] Failed to persist ${replyQuoteProvider} reply quote for task run ${taskRun.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const result = await client.commands.sendPrompt.mutate({
      prompt:
        outOfBandContext && typeof parsed.prompt === 'string'
          ? withOutOfBandContext(outOfBandContext, parsed.prompt)
          : parsed.prompt,
      quoteText: parsed.prompt,
      taskTool: parsed.taskTool,
      images: parsed.images,
      source: parsed.source,
      clientMessageId: parsed.clientMessageId,
      userName: promptUserName,
      userImageUrl: parsed.userImageUrl,
      autoSteerWhenQueued: requiresActorHandoff
        ? true
        : parsed.autoSteerWhenQueued,
    });

    if (typeof parsed.prompt === 'string' && parsed.prompt.trim().length > 0) {
      await retireTaskPrReviewOffersAfterReply(parsed.taskId);
    }

    if (
      parsed.source === 'web' &&
      typeof parsed.prompt === 'string' &&
      resolveSourceControlProviderFromPayload(taskRun.payload) === 'github'
    ) {
      await trackLatestUserMessageForReplyQuote({
        provider: 'github',
        runId: taskRun.id,
        text: parsed.prompt,
        userName: promptUserName ?? 'Someone',
      });
    }

    return result;
  } catch (error) {
    if (communicationReplyQuoteId && replyQuoteProvider) {
      await clearLatestUserMessageForReplyQuoteIfId(
        replyQuoteProvider,
        taskRun.id,
        communicationReplyQuoteId,
      );
    }

    await releaseOutOfBandContext(outOfBandContext);

    if (didSwitchActingUser) {
      await restoreActingUserIdAfterFailedSandboxDelivery({
        runId: taskRun.id,
        previousActingUserId,
        attemptedActingUserId: auth.userId,
      });
    }

    if (error instanceof TRPCClientError) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: error.message,
      });
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function answerSandboxUserInputRequestCommand(
  auth: UserAuthSuccess,
  input: z.input<typeof answerSandboxUserInputRequestInputSchema>,
) {
  const parsed = answerSandboxUserInputRequestInputSchema.parse(input);
  const { taskRun } = await getResolvedSandboxTaskRunByTaskId(auth, {
    taskId: parsed.taskId,
  });

  if (!taskRun.sandboxServerUrl) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: "The task hasn't started yet. Try again in a few seconds.",
    });
  }

  await assertSandboxRpcEndpointReachable(taskRun.sandboxServerUrl);

  const authToken = await createRunToken({
    runId: taskRun.id,
    userId: auth.userId,
    timeoutMs: SANDBOX_PROMPT_TOKEN_TIMEOUT_MS,
  });
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    SANDBOX_PROMPT_TIMEOUT_MS,
  );

  const previousActingUserId = taskRun.actingUserId;
  let didSwitchActingUser = false;

  try {
    await touchTaskActivity(db, parsed.taskId);

    didSwitchActingUser = await syncActingUserIdBeforeSandboxDelivery({
      runId: taskRun.id,
      currentActingUserId: previousActingUserId,
      nextActingUserId: auth.userId,
    });

    const client = createSandboxServerRpcClient({
      links: [
        httpBatchLink({
          url: `${taskRun.sandboxServerUrl}/trpc`,
          transformer: superjson,
          headers: () => ({ Authorization: `Bearer ${authToken}` }),
          fetch: (url, init) =>
            fetch(url, { ...init, signal: controller.signal }),
        }),
      ],
    });

    return await client.commands.answerUserInputRequest.mutate({
      requestId: parsed.requestId,
      answers: parsed.answers,
      userName: getAuthenticatedPromptUserName(auth),
    });
  } catch (error) {
    if (didSwitchActingUser) {
      await restoreActingUserIdAfterFailedSandboxDelivery({
        runId: taskRun.id,
        previousActingUserId,
        attemptedActingUserId: auth.userId,
      });
    }

    if (error instanceof TRPCClientError) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: error.message,
      });
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getResolvedSandboxTaskRunByTaskId(
  auth: UserAuthSuccess,
  input: { taskId: string },
) {
  const taskAccess = await resolveTaskByIdAccessCommand(auth, input);

  if (taskAccess.kind !== 'resolved') {
    throw new Error(`Task ${input.taskId} not found`);
  }

  return getResolvedSandboxTaskRunForTaskAccess(auth, input, taskAccess);
}

type ResolvedSandboxTaskAccess = Extract<
  TaskByIdAccessResult,
  { kind: 'resolved' }
>;

type SandboxTaskRunDetail = TaskRunDetail & {
  prRepo: string | null;
  prNumber: number | null;
  pullRequests?: Array<{
    repository: string;
    prNumber: number;
    prUrl?: string;
  }>;
};

function applyResolvedTaskPullRequestFallback<T extends TaskRunDetail>(
  taskRun: T,
  taskTaskRun: ResolvedSandboxTaskAccess['task']['taskRun'],
): T & {
  prRepo: string | null;
  prNumber: number | null;
  pullRequests: NonNullable<
    ResolvedSandboxTaskAccess['task']['taskRun']
  >['pullRequests'];
} {
  return {
    ...taskRun,
    prRepo: taskTaskRun?.prRepo ?? null,
    prNumber: taskTaskRun?.prNumber ?? null,
    pullRequests: taskTaskRun?.pullRequests ?? [],
  };
}

async function getResolvedSandboxTaskRunForTaskAccess(
  auth: UserAuthSuccess,
  input: { taskId: string },
  taskAccess: ResolvedSandboxTaskAccess,
) {
  const { task: taskById } = taskAccess;

  if (!taskById.taskRun) {
    throw new Error(`Task run for task ${input.taskId} not found`);
  }

  const runRow = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, taskById.taskRun.id),
    with: { actingUser: true },
  });

  if (!runRow) {
    throw new Error(
      `Task run ${taskById.taskRun.id} for task ${input.taskId} not found`,
    );
  }

  const { actingUser: runActingUser, ...run } = runRow;

  let taskRun: SandboxTaskRunDetail = applyResolvedTaskPullRequestFallback(
    {
      ...run,
      user: runActingUser ?? null,
      actingUser: runActingUser ?? null,
      refetchInterval: undefined,
    },
    taskById.taskRun,
  );

  if (isExitedRunStatus(taskRun.status) && taskRun.snapshotId) {
    const successor = await findActiveSuccessorTaskRun(
      taskRun.id,
      auth,
      taskRun.taskId,
    );

    if (successor) {
      taskRun = applyResolvedTaskPullRequestFallback(
        successor,
        taskById.taskRun,
      );
    }
  }

  return {
    task: taskById,
    taskRun: {
      ...taskRun,
      canRetryFailedStart: await canRetryFailedStart(taskRun),
    },
  };
}

export const updateTaskModelSelectionInputSchema = z.object({
  taskId: z.string(),
  role: z.enum(['coding', ...TASK_MODEL_OVERRIDE_ROLES]),
  model: z
    .string()
    .trim()
    .min(1)
    .regex(/^[^/\s]+\/.+$/u, 'Model must use provider/model format.')
    .nullable(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable(),
});

export async function updateTaskModelSelectionCommand(
  auth: UserAuthSuccess,
  input: z.input<typeof updateTaskModelSelectionInputSchema>,
) {
  const parsed = updateTaskModelSelectionInputSchema.parse(input);
  const { taskRun } = await getResolvedSandboxTaskRunByTaskId(auth, {
    taskId: parsed.taskId,
  });

  try {
    await applyTaskModelSelectionToRun({
      runId: taskRun.id,
      role: parsed.role,
      model: parsed.model,
      reasoningEffort: parsed.reasoningEffort,
    });
  } catch (error) {
    if (error instanceof TaskModelSelectionError) {
      throw new TRPCError({
        code:
          error.code === 'model_not_allowed' || error.code === 'invalid_model'
            ? 'BAD_REQUEST'
            : 'PRECONDITION_FAILED',
        message: error.message,
      });
    }

    throw error;
  }

  let application: 'restarted' | 'deferred' | 'unavailable' | 'offline' =
    'offline';

  if (taskRun.sandboxServerUrl && !isExitedRunStatus(taskRun.status)) {
    try {
      const authToken = await createRunToken({
        runId: taskRun.id,
        userId: auth.userId,
        timeoutMs: SANDBOX_PROMPT_TOKEN_TIMEOUT_MS,
      });
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        SANDBOX_PROMPT_TIMEOUT_MS,
      );

      try {
        const client = createSandboxServerRpcClient({
          links: [
            httpBatchLink({
              url: `${taskRun.sandboxServerUrl}/trpc`,
              transformer: superjson,
              headers: () => ({ Authorization: `Bearer ${authToken}` }),
              fetch: (url, init) =>
                fetch(url, { ...init, signal: controller.signal }),
            }),
          ],
        });
        const result = await client.commands.applyTaskModelSettings.mutate();
        application = result.application;
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      console.warn(
        `[updateTaskModelSelection] Live apply failed for task run ${taskRun.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return { success: true as const, application };
}

export async function takeOverBrowserControlCommand(
  auth: UserAuthSuccess,
  input: { taskId: string },
) {
  const { taskRun } = await getResolvedSandboxTaskRunByTaskId(auth, input);

  const [updatedTaskRun] = await db
    .update(taskRuns)
    .set({ actingUserId: auth.userId })
    .where(eq(taskRuns.id, taskRun.id))
    .returning({
      id: taskRuns.id,
      actingUserId: taskRuns.actingUserId,
    });

  if (!updatedTaskRun) {
    throw new Error(
      'Task run not found or you do not have permission to control this browser',
    );
  }

  return { success: true as const, taskRun: updatedTaskRun };
}

export async function getSandboxSessionByTaskIdCommand(
  auth: UserAuthSuccess,
  input: { taskId: string },
) {
  const taskAccess = await resolveTaskByIdAccessCommand(auth, input);

  if (taskAccess.kind !== 'resolved') {
    return {
      taskId: input.taskId,
      task: null,
      taskRun: null,
      prompt: null,
      sessionState: 'not-found' as const,
      refetchInterval: undefined,
    };
  }

  const { taskRun, task: taskById } =
    await getResolvedSandboxTaskRunForTaskAccess(auth, input, taskAccess);

  if (
    taskRun.payloadKind === TaskPayloadKind.SnapshotResume &&
    taskRun.sourceRunId
  ) {
    const sourceRun = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, taskRun.sourceRunId),
      columns: { payload: true },
    });

    restoreSnapshotResumeVisiblePromptFields(
      taskRun.payload as Record<string, unknown>,
      sourceRun?.payload,
    );
  }

  const actingUser = taskRun.actingUser ?? taskRun.user;

  const task = taskById;

  const onboardingEnvironmentId = shouldExposeOnboardingEnvironment({
    taskWorkflow: task.workflow,
    taskRunStatus: taskRun.status,
    taskRunPhase: taskRun.taskPhase,
  })
    ? getEnvironmentDefinitionIdFromPayload(taskRun.payload)
    : null;

  const onboardingEnvironment = onboardingEnvironmentId
    ? await db.query.environments.findFirst({
        where: eq(environments.id, onboardingEnvironmentId),
        columns: {
          name: true,
          isVerified: true,
          verificationTaskId: true,
          verifiedAt: true,
          verificationError: true,
          config: true,
        },
      })
    : null;

  const activeVerificationTaskRun = onboardingEnvironment?.verificationTaskId
    ? await db.query.taskRuns.findFirst({
        where: and(
          eq(taskRuns.taskId, onboardingEnvironment.verificationTaskId),
          inArray(taskRuns.status, [...activeRunStatuses]),
        ),
        columns: { status: true },
      })
    : null;

  const onboardingEnvironmentWithVerification = onboardingEnvironment
    ? {
        ...onboardingEnvironment,
        verificationTaskActive: Boolean(activeVerificationTaskRun),
      }
    : null;

  const shouldCheckBootFailureMessages =
    taskRun.status === RunStatus.Failed ||
    taskRun.status === RunStatus.Canceled;

  const shouldCheckHarnessMessages =
    !isExitedRunStatus(taskRun.status) && !isBootingRunStatus(taskRun.status);

  const [bootFailureMessage, firstHarnessMessage] = await Promise.all([
    shouldCheckBootFailureMessages
      ? db.query.taskMessages.findFirst({
          where: eq(taskMessages.runId, taskRun.id),
          columns: { id: true },
        })
      : Promise.resolve(null),
    shouldCheckHarnessMessages
      ? db.query.taskMessages.findFirst({
          where: and(
            eq(taskMessages.runId, taskRun.id),
            isNotNull(taskMessages.role),
            not(eq(taskMessages.role, 'user')),
          ),
          columns: { id: true },
        })
      : Promise.resolve(null),
  ]);

  const hasMessages = !!bootFailureMessage;
  const hasHarnessMessages = !!firstHarnessMessage;
  const payloadPrompt = getTaskRunVisiblePrompt(taskRun);
  const prompt: {
    text?: string;
    images?: string[];
    visibleInTranscript: boolean;
  } | null =
    payloadPrompt ??
    (typeof task.prompt === 'string' && task.prompt.trim().length > 0
      ? {
          text: task.prompt,
          visibleInTranscript: true,
        }
      : null);
  const hasInitialPrompt =
    Boolean(prompt?.text?.trim()) || Boolean(prompt?.images?.length);

  const sessionState = getSessionState(taskRun, {
    hasMessages,
    hasHarnessMessages,
  });
  const shouldPollForAutomaticRetry =
    taskRun.canRetryFailedStart === true &&
    shouldPollForAutomaticFailedStartRetry({
      sessionState,
      canRetryFailedStart: true,
      failedStartRetryCount: await countFailedStartRetries(taskRun.taskId),
      hasFastAgentParent: Boolean(
        getFastAgentParentFromPayload(taskRun.payload),
      ),
    });
  const resolvedPreviewRuntimeConfig =
    await resolveEffectivePreviewRuntimeConfig({
      runtimeEnv: process.env,
      defaultPreviewProxyBaseUrl: Env.PREVIEW_PROXY_BASE_URL,
      defaultPreviewDomains: Env.PREVIEW_DOMAINS,
    });

  const refetchInterval = (() => {
    if (shouldPollForAutomaticRetry) {
      return 2_000;
    }

    if (
      shouldPollForFirstHarnessMessage({
        sessionState,
        taskRunStatus: taskRun.status,
        hasHarnessMessages,
        hasInitialPrompt,
      })
    ) {
      return 2_000;
    }

    if (
      (taskRun.sleepRequestedAt || taskRun.snapshotRequestedAt) &&
      !isExitedRunStatus(taskRun.status) &&
      !taskRun.snapshotCreatedAt &&
      !taskRun.snapshotFailedAt
    ) {
      return 2_000;
    }
    return taskRun.refetchInterval;
  })();

  return {
    taskId: task.id,
    task,
    taskRun: {
      ...taskRun,
      actingUser,
      previewProxyBaseUrl:
        resolvedPreviewRuntimeConfig.effective.previewProxyBaseUrl,
      previewProxySubdomainSuffix:
        resolvedPreviewRuntimeConfig.effective.previewProxySubdomainSuffix,
    },
    prompt,
    onboardingEnvironment: onboardingEnvironmentWithVerification,
    sessionState,
    refetchInterval,
  };
}
