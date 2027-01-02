import {
  createFastAgentSlackTaskLauncher,
  type FastAgentSlackTaskLauncherParams,
  type LaunchFastAgentTask,
} from '@roomote/cloud-agents/server';
import { buildSelectedTaskSessionUrl } from '@roomote/communication';
import { RunStatus } from '@roomote/types';
import { db, getSessionForTask } from '@roomote/db/server';
import {
  buildSlackLiveTaskCardBlocks,
  SLACK_SESSION_LIVE_TASK_CARD_MESSAGES,
} from './live-task-card-blocks';
import {
  buildSlackLiveTaskTitle,
  getSlackLiveTaskStreamData,
  setSlackLiveTaskStreamData,
} from './live-task-stream';
import type { SlackNotifier } from './slack-notifier';
import { settleSlackLiveTaskCardForRun } from './settle-live-task-card';

type SlackLiveTaskCardNotifier = Pick<
  SlackNotifier,
  | 'normalizeIncomingText'
  | 'postMessage'
  | 'postMessageDetailed'
  | 'updateMessage'
>;

const STARTING_TASK_TITLE = 'Starting task…';

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createFastAgentSlackLiveTaskLauncher(
  params: Omit<
    FastAgentSlackTaskLauncherParams,
    'liveTaskStream' | 'afterKickoff' | 'onQueueFailure' | 'rendersTaskLink'
  > & {
    slack: SlackLiveTaskCardNotifier;
  },
): LaunchFastAgentTask {
  const { slack, ...launcherParams } = params;

  const postTaskLink = async (taskUrl: string): Promise<void> => {
    const label = 'Open in Roomote';
    try {
      await slack.postMessage({
        channel: launcherParams.channelId,
        thread_ts: launcherParams.threadTs,
        text: `${label}: ${taskUrl}`,
        blocks: [{ type: 'markdown', text: `[${label}](${taskUrl})` }],
        unfurl_links: false,
        unfurl_media: false,
      });
    } catch (error) {
      console.error(
        `[Fast Agent] Failed to post the task link fallback: ${describeError(error)}`,
      );
    }
  };

  const startLiveTaskCard = async (
    taskRun: { id: number; taskId: string },
    context: { prompt: string; taskUrl: string },
  ): Promise<void> => {
    const taskUpdateId = `roomote-task-${taskRun.taskId}`;
    let messageTs: string | undefined;
    let destinationUrl = context.taskUrl;

    try {
      const linkedSession = await getSessionForTask(db, taskRun.taskId);
      destinationUrl = linkedSession
        ? buildSelectedTaskSessionUrl({
            taskUrl: context.taskUrl,
            sessionId: linkedSession.id,
            taskId: taskRun.taskId,
          })
        : context.taskUrl;
      if (await getSlackLiveTaskStreamData(taskRun.taskId)) {
        return;
      }

      const posted = await slack.postMessageDetailed({
        channel: launcherParams.channelId,
        thread_ts: launcherParams.threadTs,
        ...buildSlackLiveTaskCardBlocks({
          taskUpdateId,
          title: STARTING_TASK_TITLE,
          status: 'in_progress',
          taskUrl: destinationUrl,
        }),
        unfurl_links: false,
        unfurl_media: false,
      });
      messageTs = posted.ts;

      if (!messageTs) {
        if (posted.skippedMissingThreadRoot) {
          return;
        }
        console.warn(
          `[Fast Agent] Slack rejected the task card for run ${taskRun.id} (${posted.slackErrorCode ?? (posted.transportError ? 'transport error' : 'unknown')}); posting the task link instead.`,
        );
        await postTaskLink(destinationUrl);
        return;
      }

      await setSlackLiveTaskStreamData(taskRun.taskId, {
        teamId: launcherParams.teamId,
        channel: launcherParams.channelId,
        messageTs,
        taskId: taskRun.taskId,
        taskUpdateId,
        threadTs: launcherParams.threadTs,
        title: buildSlackLiveTaskTitle(context.prompt),
        taskUrl: destinationUrl,
      });
    } catch (error) {
      console.error(
        `[Fast Agent] Failed to post the Slack task card for run ${taskRun.id}: ${describeError(error)}`,
      );

      if (!messageTs) {
        await postTaskLink(destinationUrl);
        return;
      }

      let settled = false;
      try {
        settled = await slack.updateMessage({
          channel: launcherParams.channelId,
          ts: messageTs,
          message: buildSlackLiveTaskCardBlocks({
            taskUpdateId,
            title: STARTING_TASK_TITLE,
            status: 'error',
            output: SLACK_SESSION_LIVE_TASK_CARD_MESSAGES.trackingUnavailable,
            taskUrl: destinationUrl,
          }),
        });
      } catch (updateError) {
        console.error(
          `[Fast Agent] Failed to settle the untracked task card for run ${taskRun.id}: ${describeError(updateError)}`,
        );
      }
      if (!settled) {
        await postTaskLink(destinationUrl);
      }
    }
  };

  const launchTask = createFastAgentSlackTaskLauncher({
    ...launcherParams,
    liveTaskStream: true,
    afterKickoff: startLiveTaskCard,
    onQueueFailure: async (taskRun) => {
      await settleSlackLiveTaskCardForRun({
        taskId: taskRun.taskId,
        payload: { liveTaskStream: true },
        status: RunStatus.Canceled,
      });
    },
    rendersTaskLink: true,
  });

  return async (input) => {
    const prompt = await slack
      .normalizeIncomingText(input.prompt, { preserveMentions: true })
      .catch((error) => {
        console.warn(
          `[Fast Agent] Failed to normalize the Slack task prompt: ${describeError(error)}`,
        );
        return input.prompt;
      });

    return launchTask({ ...input, prompt });
  };
}
