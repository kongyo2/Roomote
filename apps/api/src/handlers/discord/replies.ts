import type { DiscordInteraction } from '@roomote/communication/discord-event';
import {
  DiscordApiError,
  type CommunicationMessageButton,
  type DiscordCommunicationProvider,
} from '@roomote/communication';
import { DISCORD_MAX_EMBEDS_PER_MESSAGE } from '@roomote/communication/discord-provider';

import type { DiscordChannelContext } from './task-launch.js';

type DiscordInteractionReplyContext = {
  interaction: DiscordInteraction;
  interactionDeferred: boolean;
};

export async function replyToDiscordEvent(input: {
  provider: DiscordCommunicationProvider;
  applicationId: string;
  channel: DiscordChannelContext;
  interaction?: DiscordInteractionReplyContext;
  text: string;
  buttons?: CommunicationMessageButton[][];
  images?: Array<{ url: string; altText: string; contentType?: string }>;
  ephemeral?: boolean;
  replyToMessageId?: string;
}) {
  if (input.interaction?.interactionDeferred) {
    let interactionResponse:
      | Awaited<ReturnType<typeof input.provider.editInteractionResponse>>
      | undefined;
    try {
      interactionResponse = await input.provider.editInteractionResponse({
        applicationId: input.applicationId,
        interactionToken: input.interaction.interaction.token,
        text: input.text,
        ...(input.buttons ? { buttons: input.buttons } : {}),
        ...(input.images?.length
          ? {
              images: input.images.slice(0, DISCORD_MAX_EMBEDS_PER_MESSAGE),
            }
          : {}),
      });
    } catch (error) {
      if (!(error instanceof DiscordApiError) || error.status !== 404) {
        throw error;
      }
    }

    if (interactionResponse) {
      const remainingImages =
        input.images?.slice(DISCORD_MAX_EMBEDS_PER_MESSAGE) ?? [];
      if (remainingImages.length > 0) {
        await input.provider.postMessage({
          channelId: input.channel.parentChannelId ?? input.channel.channelId,
          ...(input.channel.parentChannelId
            ? { threadId: input.channel.channelId }
            : {}),
          ...(input.replyToMessageId
            ? { replyToMessageId: input.replyToMessageId }
            : {}),
          images: remainingImages,
        });
      }
      return interactionResponse;
    }
  }
  return input.provider.postMessage({
    channelId: input.channel.parentChannelId ?? input.channel.channelId,
    ...(input.channel.parentChannelId
      ? { threadId: input.channel.channelId }
      : {}),
    text: input.text,
    ...(input.buttons ? { buttons: input.buttons } : {}),
    ...(input.images?.length ? { images: input.images } : {}),
    ...(input.replyToMessageId
      ? { replyToMessageId: input.replyToMessageId }
      : {}),
  });
}
