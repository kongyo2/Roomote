import {
  discordEventToQueuedCommunicationMessage,
  getDiscordMessageAttachments,
  getDiscordMessageContent,
  isDiscordAudioAttachment,
  isDiscordBotMentioned,
  type DiscordGatewayEvent,
  type DiscordMessage,
} from '@roomote/communication/discord-event';
import { type DiscordCommunicationProvider } from '@roomote/communication/discord-provider';
import { getBackgroundAgentSettingsForDeployment } from '@roomote/db/server';
import {
  AUTO_START_CHANNEL_CACHE_TTL_SECONDS,
  getRedis,
  REDIS_KEYS,
  syncAutoStartChannelCacheBestEffort,
} from '@roomote/redis';
import {
  findDiscordInstallationByGuildId,
  findDiscordMappedUserId,
} from '@roomote/sdk/server';
import {
  MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE,
  isDeploymentReadOnlyError,
  type TaskInitiator,
} from '@roomote/types';

import { apiLogger } from '../../logging.js';
import { checkAutoStartChannelCache } from '../shared/auto-start-cache.js';
import {
  CHANNEL_AUTO_START_FAILURE_MESSAGE,
  evaluateChannelLaunchGate,
} from '../shared/channel-launch-gate.js';
import {
  buildDiscordChannelAutoStartLinkMessage,
  claimAccountLinkDmSlot,
  isDiscordDmBlockedError,
  markAccountLinkDmSent,
  releaseAccountLinkDmSlot,
} from './account-link.js';
import { processDiscordAttachments } from './attachments.js';
import {
  getDiscordFastConversationId,
  processDiscordFastAgentMessage,
  startDiscordFastAgentResponse,
} from './fast-agent.js';
import { rememberPendingDiscordAccountLinkTask } from './pending-account-link-task.js';
import {
  discordMetadataForChannel,
  type DiscordChannelContext,
} from './task-launch.js';

const CHANNEL_AUTO_START_CHANNEL_TYPES = new Set([0, 5]);
const CHANNEL_AUTO_START_MESSAGE_TYPES = new Set([0, 19]);

const DISCORD_AUTO_START_LOCK_PREFIX = 'discord:auto-start-lock:';
const AUTO_START_LOCK_TTL_SECONDS = 60;

async function sendLaunchFailureBestEffort(input: {
  provider: DiscordCommunicationProvider;
  channelId: string;
  messageId: string;
  isBotAuthored: boolean;
}): Promise<void> {
  if (input.isBotAuthored) {
    return;
  }

  await input.provider
    .postMessage({
      channelId: input.channelId,
      replyToMessageId: input.messageId,
      text: CHANNEL_AUTO_START_FAILURE_MESSAGE,
    })
    .catch((error) => {
      apiLogger.warn(
        `[DiscordChannelAutoStart] Failed to post launch failure for ${input.channelId}:${input.messageId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

async function sendLinkNudgeBestEffort(input: {
  provider: DiscordCommunicationProvider;
  discordUserId: string;
  channelName: string;
}): Promise<void> {
  const slot = await claimAccountLinkDmSlot(input.discordUserId);
  if (slot !== 'claimed') {
    return;
  }

  try {
    const dmChannel = await input.provider.createDirectMessage(
      input.discordUserId,
    );
    await input.provider.postMessage({
      channelId: dmChannel.id,
      text: await buildDiscordChannelAutoStartLinkMessage(input.channelName),
    });
    await markAccountLinkDmSent(input.discordUserId);
  } catch (error) {
    await releaseAccountLinkDmSlot(input.discordUserId);
    if (isDiscordDmBlockedError(error)) {
      apiLogger.info(
        `[DiscordChannelAutoStart] Could not DM link nudge to ${input.discordUserId} (DMs blocked)`,
      );
      return;
    }
    apiLogger.warn(
      `[DiscordChannelAutoStart] Failed to DM link nudge to ${input.discordUserId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function maybeHandleDiscordChannelAutoStart(input: {
  event: DiscordGatewayEvent;
  message: DiscordMessage;
  channel: DiscordChannelContext;
  provider: DiscordCommunicationProvider;
  applicationId: string;
  botUserId: string;
}): Promise<boolean> {
  const { event, message, channel, provider, botUserId } = input;

  if (
    channel.isDirectMessage ||
    channel.isThread ||
    !channel.guildId ||
    !CHANNEL_AUTO_START_CHANNEL_TYPES.has(channel.channelType)
  ) {
    return false;
  }

  if (
    typeof message.type === 'number' &&
    !CHANNEL_AUTO_START_MESSAGE_TYPES.has(message.type)
  ) {
    return false;
  }

  if (message.author.id === botUserId) {
    return false;
  }

  if (
    !getDiscordMessageContent(message) &&
    getDiscordMessageAttachments(message).length === 0
  ) {
    return false;
  }

  const redis = getRedis();
  const cacheKey = REDIS_KEYS.DISCORD_AUTO_START_CHANNEL;
  const cacheResult = await checkAutoStartChannelCache({
    redis,
    cacheKey,
    channelId: channel.channelId,
    logContext: 'DiscordChannelAutoStart',
  });

  if (cacheResult.status === 'empty') {
    return false;
  }

  const settings = await getBackgroundAgentSettingsForDeployment();
  const configuredTargets = settings.channelAutoStartEnabled
    ? settings.channelAutoStartDiscordChannels
    : [];
  const configuredChannelIds = configuredTargets.map(
    ({ channelId }) => channelId,
  );
  const shouldRefreshCache =
    cacheResult.status === 'legacy' ||
    cacheResult.status === 'mismatch' ||
    cacheResult.status === 'miss' ||
    (cacheResult.status === 'hit' &&
      !configuredChannelIds.includes(channel.channelId));

  if (shouldRefreshCache) {
    void syncAutoStartChannelCacheBestEffort({
      redis,
      key: cacheKey,
      channelIds: configuredChannelIds,
      onError: (error) => {
        apiLogger.warn(
          `[DiscordChannelAutoStart] Failed to sync auto-start channel cache (ttl ${AUTO_START_CHANNEL_CACHE_TTL_SECONDS}s): ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    });
  }

  const matchedTarget = configuredTargets.find(
    (target) => target.channelId === channel.channelId,
  );
  if (!matchedTarget) {
    return false;
  }

  const logContext = `configured channel auto-start ${channel.channelId}:${message.id}`;
  const isBotAuthored =
    message.author.bot === true || typeof message.webhook_id === 'string';
  const authorDisplayName =
    message.author.global_name?.trim() || message.author.username;

  let initiator: TaskInitiator;
  let launchOwnerUserId: string | undefined;
  let queuedMessageUserId: string | undefined;

  if (isBotAuthored) {
    initiator = {
      kind: 'automation',
      key: 'slack_channel_auto_start',
      actor: {
        externalId: message.author.id,
        ...(authorDisplayName ? { displayName: authorDisplayName } : {}),
      },
    };
  } else {
    const mappedUserId = await findDiscordMappedUserId(message.author.id);

    if (!mappedUserId) {
      await rememberPendingDiscordAccountLinkTask({
        discordUserId: message.author.id,
        event,
      }).catch((error) => {
        apiLogger.warn(
          `[DiscordChannelAutoStart] Failed to remember pending task for unlinked user ${message.author.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      await sendLinkNudgeBestEffort({
        provider,
        discordUserId: message.author.id,
        channelName: channel.channelName,
      });
      return true;
    }

    initiator = {
      kind: 'user',
      externalId: message.author.id,
      ...(authorDisplayName ? { displayName: authorDisplayName } : {}),
      matchedUserId: mappedUserId,
    };
    launchOwnerUserId = mappedUserId;
    queuedMessageUserId = mappedUserId;
  }

  const messageAttachments = getDiscordMessageAttachments(message);
  const processedAttachments = messageAttachments.length
    ? messageAttachments.some(isDiscordAudioAttachment)
      ? await processDiscordAttachments(messageAttachments, {
          ...(queuedMessageUserId ? { userId: queuedMessageUserId } : {}),
          userTextContext: message.content,
        })
      : await processDiscordAttachments(messageAttachments)
    : { images: [], attachmentTexts: [], warnings: [] };
  for (const warning of processedAttachments.warnings) {
    apiLogger.warn(`[DiscordChannelAutoStart] Attachment warning: ${warning}`);
  }

  const queuedMessage = discordEventToQueuedCommunicationMessage(event, {
    botUserId,
    ...(queuedMessageUserId ? { userId: queuedMessageUserId } : {}),
    channelAutoStart: true,
    ...(channel.parentChannelId
      ? { parentChannelId: channel.parentChannelId }
      : {}),
    attachmentImages: processedAttachments.images,
    attachmentText: processedAttachments.attachmentTexts,
  });
  if (!queuedMessage) {
    apiLogger.info(
      `[DiscordChannelAutoStart] Skipping ${logContext}: no usable message content`,
    );
    return true;
  }

  const launchLockKey = `${DISCORD_AUTO_START_LOCK_PREFIX}${message.id}`;
  const lockAcquired = await redis.set(
    launchLockKey,
    '1',
    'EX',
    AUTO_START_LOCK_TTL_SECONDS,
    'NX',
  );
  if (lockAcquired !== 'OK') {
    apiLogger.info(
      `[DiscordChannelAutoStart] Skipping ${logContext}: launch lock already held`,
    );
    return true;
  }
  const releaseLaunchLock = async () => {
    await redis.del(launchLockKey).catch(() => undefined);
  };

  const metadata = discordMetadataForChannel({
    channel,
    messageId: message.id,
    anchorMessageId: message.id,
  });
  const fastEntry = {
    event,
    question: queuedMessage.text,
    ...(processedAttachments.images.length
      ? { images: processedAttachments.images }
      : {}),
    ...(matchedTarget.instructions?.trim()
      ? { agentContext: matchedTarget.instructions.trim() }
      : {}),
    sender: message.author,
    provider,
    applicationId: input.applicationId,
    channel,
    metadata,
    conversationId: getDiscordFastConversationId(channel, message.id),
    directedAtRoomote: true,
  };

  void (async () => {
    try {
      const launchCriteria = matchedTarget.launchCriteria?.trim();

      if (launchCriteria) {
        const gateResult = await evaluateChannelLaunchGate({
          redis,
          provider: 'discord',
          channelId: channel.channelId,
          channelName: channel.channelName,
          messageText: queuedMessage.text,
          botMentioned: isDiscordBotMentioned(message, botUserId),
          launchCriteria,
          isBotAuthored,
          logContext,
        });

        if (!gateResult.shouldLaunch) {
          if (gateResult.skipReason === 'classifier_error') {
            await sendLaunchFailureBestEffort({
              provider,
              channelId: channel.channelId,
              messageId: message.id,
              isBotAuthored,
            });
          }
          await releaseLaunchLock();
          return;
        }
      }

      if (!isBotAuthored) {
        await processDiscordFastAgentMessage({
          ...fastEntry,
          senderUserId: launchOwnerUserId!,
          visibleInTranscript: true,
        });
        return;
      }

      const installation = channel.guildId
        ? await findDiscordInstallationByGuildId(channel.guildId)
        : null;
      const automationLaunchUserId = installation?.installedByUserId ?? null;
      if (!automationLaunchUserId) {
        apiLogger.warn(
          `[DiscordChannelAutoStart] No installer launch identity for ${logContext}; the channel needs a linked installer before Roomote can respond to bot posts`,
        );
        await releaseLaunchLock();
        return;
      }

      const fastStart = await startDiscordFastAgentResponse({
        ...fastEntry,
        senderUserId: automationLaunchUserId,
        delegatedTaskInitiator: initiator,
        visibleInTranscript: false,
      });
      if (fastStart.accepted) {
        apiLogger.info(
          `[DiscordChannelAutoStart] Routed ${logContext} to Fast under the automation identity`,
        );
        return;
      }
      apiLogger.warn(
        `[DiscordChannelAutoStart] Fast entry not accepted (${fastStart.reason}) for ${logContext}`,
      );
      await releaseLaunchLock();
    } catch (error) {
      if (isDeploymentReadOnlyError(error)) {
        await provider
          .postMessage({
            channelId: channel.parentChannelId ?? channel.channelId,
            ...(channel.parentChannelId ? { threadId: channel.channelId } : {}),
            text: MANAGED_DEPLOYMENT_READ_ONLY_MESSAGE,
          })
          .catch(() => undefined);
        await releaseLaunchLock();
        return;
      }

      apiLogger.error(
        `[DiscordChannelAutoStart] Failed to respond for ${logContext}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await sendLaunchFailureBestEffort({
        provider,
        channelId: channel.channelId,
        messageId: message.id,
        isBotAuthored,
      });
      await releaseLaunchLock();
    }
  })();

  return true;
}
