import { RunStatus } from '@roomote/types';
import {
  SLACK_SESSION_LIVE_TASK_CARD_MESSAGES,
  type SlackTaskStreamStatus,
} from '@roomote/slack/client';
import { sdk, type TaskRun } from '@roomote/sdk/client';

import type {
  CallbackEvent,
  RunTaskCallbacks,
  RunTaskContext,
} from '../run-task';
import { isEligibleProvisionalCompletionText } from '../run-task/provisional-completion';
import { captureWorkerException } from '../monitoring/sentry';
import { getCallbackEventKey } from './utils';

const updateQueues = new Map<number, Promise<void>>();

const STARTUP_STATUS_MESSAGES: Partial<Record<RunStatus, string>> = {
  [RunStatus.Preparing]: 'Starting task…',
  [RunStatus.Spawning]: 'Starting the task…',
  [RunStatus.Connecting]: 'Connecting to the task…',
  [RunStatus.Running]: 'Task started, getting to work…',
};

const WAITING_FOR_INPUT_MESSAGE = 'Waiting for your input…';
const CONTINUING_MESSAGE = 'Continuing with your answer…';

function usesSlackLiveTaskStream(taskRun: TaskRun): boolean {
  return (
    taskRun.payload !== null &&
    typeof taskRun.payload === 'object' &&
    'liveTaskStream' in taskRun.payload &&
    taskRun.payload.liveTaskStream === true
  );
}

type SlackLiveTaskCardState = {
  status: Extract<SlackTaskStreamStatus, 'in_progress' | 'complete' | 'error'>;
  message?: string;
  finalMessage?: string;
  awaitingInput?: boolean;
  settled?: boolean;
  provisionalCompletion?: boolean;
};

type PendingRender = { settle: boolean };

function getCardState(context: RunTaskContext): SlackLiveTaskCardState {
  const existing = context.slackLiveTaskCardState;
  if (existing && typeof existing === 'object') {
    return existing as SlackLiveTaskCardState;
  }

  const next: SlackLiveTaskCardState = { status: 'in_progress' };
  context.slackLiveTaskCardState = next;
  return next;
}

function getDeliveredCardState(
  context: RunTaskContext,
): SlackLiveTaskCardState | undefined {
  const delivered = context.slackLiveTaskCardDelivered;
  return delivered && typeof delivered === 'object'
    ? (delivered as SlackLiveTaskCardState)
    : undefined;
}

function isSameCardState(
  a: SlackLiveTaskCardState | undefined,
  b: SlackLiveTaskCardState,
): boolean {
  return (
    a !== undefined &&
    a.status === b.status &&
    (a.message ?? '') === (b.message ?? '') &&
    (a.finalMessage ?? '') === (b.finalMessage ?? '') &&
    a.provisionalCompletion === b.provisionalCompletion
  );
}

async function enqueueCardRender(
  runId: number,
  render: () => Promise<void>,
): Promise<void> {
  const previous = updateQueues.get(runId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(render);
  updateQueues.set(runId, next);

  try {
    await next;
  } finally {
    if (updateQueues.get(runId) === next) {
      updateQueues.delete(runId);
    }
  }
}

function shouldProcessEvent(
  event: CallbackEvent,
  context: RunTaskContext,
): boolean {
  const lastProcessedTs =
    (context.slackLiveTaskLastProcessedTs as number | undefined) ?? 0;

  if (event.ts < lastProcessedTs) {
    return false;
  }

  const processedEventKeys =
    (context.slackLiveTaskProcessedEventKeys as Set<string> | undefined) ??
    new Set<string>();
  context.slackLiveTaskProcessedEventKeys = processedEventKeys;

  if (event.ts > lastProcessedTs) {
    context.slackLiveTaskLastProcessedTs = event.ts;
    processedEventKeys.clear();
  }

  const eventKey = getCallbackEventKey(event);
  if (processedEventKeys.has(eventKey)) {
    return false;
  }

  processedEventKeys.add(eventKey);
  return true;
}

const runsWithoutCard = new Set<number>();

async function renderCard(
  taskRun: TaskRun,
  context: RunTaskContext,
  options: { settle?: boolean } = {},
): Promise<void> {
  if (runsWithoutCard.has(taskRun.id)) {
    return;
  }

  const pending = (context.slackLiveTaskPendingRender as
    | PendingRender
    | undefined) ?? { settle: false };
  pending.settle = options.settle === true;
  context.slackLiveTaskPendingRender = pending;

  await enqueueCardRender(taskRun.id, async () => {
    const request = context.slackLiveTaskPendingRender as
      | PendingRender
      | undefined;
    if (!request) {
      return;
    }
    context.slackLiveTaskPendingRender = undefined;

    const state = { ...getCardState(context) };

    const deliveredState = getDeliveredCardState(context);
    if (
      isSameCardState(deliveredState, state) &&
      (!request.settle || getCardState(context).settled === true)
    ) {
      return;
    }

    const output =
      state.status === 'error'
        ? state.message
        : state.status === 'complete' && !state.provisionalCompletion
          ? state.finalMessage
          : undefined;
    const details =
      state.status !== 'error' && state.message !== output
        ? state.message
        : undefined;
    const result = await sdk.taskRuns.renderSlackLiveTaskCard({
      runId: taskRun.id,
      status: state.status,
      ...(details ? { details } : {}),
      ...(output ? { output } : {}),
    });

    if (!result.card) {
      runsWithoutCard.add(taskRun.id);
      return;
    }
    if (!result.updated) {
      return;
    }
    context.slackLiveTaskCardDelivered = state;
    if (request.settle && isSameCardState(getCardState(context), state)) {
      getCardState(context).settled = true;
    }
  });
}

export async function reportSlackLiveTaskStatus(
  taskRun: TaskRun,
  status: RunStatus,
  context: RunTaskContext,
): Promise<void> {
  if (status === RunStatus.Idle) {
    await finishSlackLiveTaskStream(taskRun, status, context);
    return;
  }

  const message = STARTUP_STATUS_MESSAGES[status];
  if (!message) {
    return;
  }

  const state = getCardState(context);
  if (state.status === 'error') {
    return;
  }
  state.status = 'in_progress';
  state.finalMessage = undefined;
  state.awaitingInput = false;
  state.settled = false;
  state.provisionalCompletion = false;
  state.message = message;
  await renderCard(taskRun, context);
}

export async function startSlackLiveTaskStream(
  taskRun: TaskRun,
  context: RunTaskContext,
): Promise<void> {
  const state = getCardState(context);
  if (state.status === 'error') {
    return;
  }
  state.status = 'in_progress';
  state.settled = false;
  state.awaitingInput = false;
  state.provisionalCompletion = false;
  await renderCard(taskRun, context);
}

export async function updateSlackLiveTaskStream(
  taskRun: TaskRun,
  event: CallbackEvent,
  context: RunTaskContext,
): Promise<void> {
  const state = getCardState(context);

  if (event.type === 'turn_started') {
    if (state.status === 'error' || !shouldProcessEvent(event, context)) {
      return;
    }
    if (!state.settled && state.status !== 'complete') {
      return;
    }

    state.status = 'in_progress';
    state.message = undefined;
    state.finalMessage = undefined;
    state.settled = false;
    state.provisionalCompletion = false;
    await renderCard(taskRun, context);
    return;
  }

  if (event.type === 'reasoning' || !shouldProcessEvent(event, context)) {
    return;
  }

  if (state.status === 'error') {
    return;
  }

  if (state.settled) {
    if (
      event.type === 'completion' &&
      event.provisional !== true &&
      state.status === 'complete' &&
      (state.provisionalCompletion === true || state.finalMessage === undefined)
    ) {
      state.settled = false;
    } else if (
      event.type !== 'followup' &&
      event.type !== 'request_user_input' &&
      event.type !== 'request_user_input_response'
    ) {
      return;
    } else {
      state.settled = false;
    }
  }

  if (event.type === 'completion') {
    state.status = 'complete';
    state.awaitingInput = false;
    state.finalMessage = event.text;
    if (event.provisional === true) {
      state.message = event.text;
    }
    state.provisionalCompletion = event.provisional === true;
    await renderCard(taskRun, context, { settle: true });
    return;
  }

  if (event.type === 'text') {
    const text = event.text.trim();
    if (!isEligibleProvisionalCompletionText(text)) {
      return;
    }
    state.status = 'in_progress';
    state.awaitingInput = false;
    state.message = text;
    state.provisionalCompletion = false;
    await renderCard(taskRun, context);
    return;
  }

  if (event.type === 'request_user_input' || event.type === 'followup') {
    state.status = 'in_progress';
    state.awaitingInput = true;
    state.message = WAITING_FOR_INPUT_MESSAGE;
    state.provisionalCompletion = false;
    await renderCard(taskRun, context);
    return;
  }

  if (event.type === 'request_user_input_response') {
    state.status = 'in_progress';
    state.awaitingInput = false;
    state.finalMessage = undefined;
    state.message = CONTINUING_MESSAGE;
    state.provisionalCompletion = false;
    await renderCard(taskRun, context);
  }
}

export async function finishSlackLiveTaskStream(
  taskRun: TaskRun,
  status: RunStatus,
  context: RunTaskContext,
): Promise<void> {
  const state = getCardState(context);

  if (state.status === 'error') {
    if (!state.settled) {
      await renderCard(taskRun, context, { settle: true });
    }
    return;
  }

  if (status === RunStatus.Idle) {
    if (state.settled) {
      return;
    }
    state.status = 'complete';
    if (!state.awaitingInput) {
      if (state.finalMessage === undefined) {
        state.message = SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.completed;
        state.provisionalCompletion = true;
      }
    }
    await renderCard(taskRun, context, { settle: true });
    return;
  }

  if (status === RunStatus.Completed) {
    if (state.settled || state.awaitingInput) {
      return;
    }
    state.status = 'complete';
    if (state.finalMessage === undefined) {
      state.message = SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.completed;
    }
    state.provisionalCompletion = false;
    await renderCard(taskRun, context, { settle: true });
    return;
  }

  if (status === RunStatus.Canceled) {
    state.status = 'error';
    state.message = SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.canceled;
    state.provisionalCompletion = false;
    await renderCard(taskRun, context, { settle: true });
    return;
  }

  state.status = 'error';
  state.message = SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.failed;
  state.provisionalCompletion = false;
  await renderCard(taskRun, context, { settle: true });
}

function reportCardCallbackError(
  error: unknown,
  stage: string,
  runId: number,
): void {
  captureWorkerException(error, { runId, stage });
}

export function getSlackLiveTaskStreamRunTaskCallbacks(
  taskRun: TaskRun,
): RunTaskCallbacks {
  if (!usesSlackLiveTaskStream(taskRun)) {
    return {};
  }

  return {
    onStart: async (run, _taskId, context) => {
      void startSlackLiveTaskStream(run, context).catch((error) =>
        reportCardCallbackError(error, 'slackLiveTaskStream.onStart', run.id),
      );
    },
    onMessage: async (run, _taskId, event, context) => {
      void updateSlackLiveTaskStream(run, event, context).catch((error) =>
        reportCardCallbackError(error, 'slackLiveTaskStream.onMessage', run.id),
      );
    },
    onExit: async (run, status, context) => {
      try {
        await finishSlackLiveTaskStream(run, status, context);
      } catch (error) {
        reportCardCallbackError(error, 'slackLiveTaskStream.onExit', run.id);
      }
    },
    onStatus: async (run, status, context) => {
      const update = reportSlackLiveTaskStatus(run, status, context).catch(
        (error) =>
          reportCardCallbackError(
            error,
            'slackLiveTaskStream.onStatus',
            run.id,
          ),
      );
      if (status === RunStatus.Idle) {
        await update;
      }
    },
  };
}
