import type {
  FastAgentConversation,
  FastAgentReplyStream,
} from '@roomote/cloud-agents/server';
import {
  buildFastSessionReplyFooterText,
  type FastSessionReplyFooterContext,
} from '@roomote/communication';
import {
  updateSlackThreadMessageWithFooterText,
  type SlackNotifier,
} from '@roomote/slack';

import { recordFastAgentConversationMessageBestEffort } from './fast-agent-provider-message';
import { deliverFastAgentSessionVideos } from './fast-agent-session-videos';
import { buildFastAgentSlackReplyBodyBlocks } from './fast-agent-slack-reply-blocks';

export function createSlackFastReplyStream(params: {
  slack: Pick<
    SlackNotifier,
    | 'startMessageStream'
    | 'appendMessageStream'
    | 'stopMessageStream'
    | 'deleteMessage'
    | 'updateMessage'
    | 'getMessageBlocks'
  >;
  conversation: FastAgentConversation;
  channelId: string;
  threadTs: string;
  recipientTeamId: string;
  recipientUserId: string;
  sessionId: string;
  footerContext: FastSessionReplyFooterContext;
  getQuote?: () => string | null;
  resolveImages?: (
    artifactIds: string[],
  ) => Promise<Array<{ url: string; altText: string }>>;
  onDelivered?: () => void;
}): FastAgentReplyStream {
  let messageTs: string | null = null;
  let opened = false;
  let failed = false;

  return {
    append: async (text) => {
      if (failed || !text) return;
      if (!messageTs) {
        if (opened) return;
        opened = true;
        const quote = params.getQuote?.() ?? null;
        messageTs = await params.slack.startMessageStream({
          channel: params.channelId,
          threadTs: params.threadTs,
          recipientTeamId: params.recipientTeamId,
          recipientUserId: params.recipientUserId,
          markdownText: quote ? `${quote}\n${text}` : text,
        });
        if (!messageTs) failed = true;
        return;
      }
      const appended = await params.slack.appendMessageStream({
        channel: params.channelId,
        ts: messageTs,
        markdownText: text,
      });
      if (!appended) failed = true;
    },
    finish: async (reply) => {
      const ts = messageTs;
      if (!ts) return undefined;
      messageTs = null;
      const stopped = await params.slack.stopMessageStream({
        channel: params.channelId,
        ts,
        sessionStatus: 'processing',
      });
      const quote = params.getQuote?.() ?? null;
      const images = reply.imageArtifactIds?.length
        ? ((await params.resolveImages?.(reply.imageArtifactIds)) ?? [])
        : [];
      const updateBody = async (
        message: string,
        preserveNewerCarrier = false,
      ) => {
        try {
          return await updateSlackThreadMessageWithFooterText({
            slack: params.slack,
            channel: params.channelId,
            threadTs: params.threadTs,
            messageTs: ts,
            text: quote ? `${quote}\n${message}` : message,
            bodyBlocks: buildFastAgentSlackReplyBodyBlocks({
              message,
              quote,
              charts: reply.charts,
              images,
            }),
            footerText: buildFastSessionReplyFooterText({
              provider: 'slack',
              sessionId: params.sessionId,
              ...params.footerContext,
            }),
            preserveNewerCarrier,
          });
        } catch (error) {
          console.warn(
            `[Fast Agent] Failed to apply the final body to streamed Slack reply ${ts}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        }
      };
      let updated = await updateBody(reply.message);
      const videoFallback =
        updated && reply.videoArtifactIds?.length
          ? await deliverFastAgentSessionVideos({
              artifactIds: reply.videoArtifactIds,
              sessionId: params.sessionId,
              channelId: params.channelId,
              threadTs: params.threadTs,
            })
          : '';
      if (videoFallback) {
        updated = await updateBody(
          [reply.message, videoFallback].filter(Boolean).join('\n\n'),
        );
      }
      if (!updated) {
        if (videoFallback) {
          console.warn(
            `[Fast Agent] Slack did not accept the video fallback for streamed reply ${ts}; keeping the text reply while fallback delivery retries normally.`,
          );
          return undefined;
        }
        const deleted = await params.slack
          .deleteMessage({ channel: params.channelId, ts })
          .catch(() => false);
        if (deleted || reply.videoArtifactIds?.length) {
          console.warn(
            `[Fast Agent] Slack did not accept the final body for streamed reply ${ts}; ${deleted ? 'removed the partial stream' : 'video delivery is still pending'} so the reply can post normally.`,
          );
          return undefined;
        }

        if (!stopped) {
          await params.slack.stopMessageStream({
            channel: params.channelId,
            ts,
            sessionStatus: 'processing',
          });
        }
        updated = await updateBody(reply.message, true);
        if (!updated) {
          console.error(
            `[Fast Agent] Slack did not accept the final body for streamed reply ${ts}, and the partial stream could not be removed; keeping it as the delivery.`,
          );
        }
      }
      await recordFastAgentConversationMessageBestEffort({
        sessionId: params.sessionId,
        conversation: params.conversation,
        messageId: ts,
      });
      params.onDelivered?.();
      return { messageId: ts };
    },
    abort: async () => {
      const ts = messageTs;
      if (!ts) return;
      messageTs = null;
      await params.slack.stopMessageStream({
        channel: params.channelId,
        ts,
        sessionStatus: 'processing',
      });
    },
  };
}
