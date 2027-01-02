import { z } from 'zod';

import {
  computeProviders,
  fastAgentCapabilityIdSchema,
  launchCodingHarnesses,
  REASONING_EFFORT_VALUES,
} from '@roomote/types';

import { ROOMOTE_ATTACHMENT_TEXT_MAX_CHARS } from '@roomote/cloud-agents';

const MAX_FAST_ATTACHMENT_COUNT = 20;

const MAX_FAST_ATTACHMENT_TEXT_CHARS = ROOMOTE_ATTACHMENT_TEXT_MAX_CHARS;

const fastSessionMessageInputShape = {
  text: z.string().trim(),
  images: z
    .array(
      z
        .string()
        .trim()
        .regex(
          /^data:(image\/[^;,]+);base64,(.+)$/i,
          'Image must be a base64 data URL',
        ),
    )
    .optional(),
  attachmentTexts: z
    .array(z.string().trim().min(1))
    .max(MAX_FAST_ATTACHMENT_COUNT)
    .optional(),
  model: z.string().trim().min(1).nullable().optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable().optional(),
};

export const pinnedFastSessionLaunchSchema = z.object({
  launchId: z.guid(),
  repo: z.string().trim().min(1),
  branch: z.string().trim().min(1).optional(),
  sha: z.string().trim().min(1).optional(),
  environmentId: z.guid().optional(),
  harness: z.enum(launchCodingHarnesses).optional(),
  computeProvider: z.enum(computeProviders).optional(),
});

export type PinnedFastSessionLaunchInput = z.infer<
  typeof pinnedFastSessionLaunchSchema
>;

function requireFastSessionContent(
  input: {
    text: string;
    images?: string[];
    attachmentTexts?: string[];
    pinnedLaunch?: unknown;
    voiceCall?: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (input.pinnedLaunch || input.voiceCall) {
    return;
  }
  if (!input.text && !input.images?.length && !input.attachmentTexts?.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Text or at least one attachment is required',
      path: ['text'],
    });
  }

  const attachmentTextChars = (input.attachmentTexts ?? []).reduce(
    (total, attachmentText) => total + attachmentText.length,
    0,
  );
  if (attachmentTextChars > MAX_FAST_ATTACHMENT_TEXT_CHARS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Extracted attachment text exceeds the ${MAX_FAST_ATTACHMENT_TEXT_CHARS.toLocaleString('en-US')} character limit`,
      path: ['attachmentTexts'],
    });
  }
}

export const startFastSessionInputSchema = z
  .object({
    ...fastSessionMessageInputShape,
    conversationId: z.guid().optional(),
    privacy: z.enum(['shared', 'private']).optional(),
    pinnedLaunch: pinnedFastSessionLaunchSchema.optional(),
    voiceCall: z.boolean().optional(),
    autoToolApprovals: z.boolean().optional(),
  })
  .superRefine(requireFastSessionContent);

export const fastSessionAutoToolApprovalsInputSchema = z.object({
  sessionId: z.guid().optional(),
});

export const setFastSessionAutoToolApprovalsInputSchema = z.object({
  sessionId: z.guid(),
  enabled: z.boolean(),
});

export const replyToFastSessionInputSchema = z
  .object({
    sessionId: z.guid(),
    clientMessageId: z.guid().optional(),
    voiceMode: z.boolean().optional(),
    ...fastSessionMessageInputShape,
  })
  .superRefine(requireFastSessionContent);

export const deleteFastSessionQueuedMessageInputSchema = z.object({
  sessionId: z.guid(),
  clientMessageId: z.guid(),
});

export const steerFastSessionQueuedMessageInputSchema = z.object({
  sessionId: z.guid(),
  clientMessageId: z.guid(),
});

export const stopFastSessionInputSchema = z.object({
  sessionId: z.guid(),
});

export const fastSessionPrReviewActionInputSchema = z.object({
  sessionId: z.guid(),
  deliveryId: z.guid(),
  choice: z.enum(['yes', 'auto', 'dismiss']),
});

export const fastSessionCapabilityOfferResponseInputSchema = z.object({
  sessionId: z.guid(),
  offerId: z.string().min(1),
  capability: fastAgentCapabilityIdSchema,
  resolution: z.enum(['completed', 'dismissed']),
  selectedIds: z.array(z.string().min(1)).max(20).optional(),
});

export const updateFastSessionModelSelectionInputSchema = z.object({
  sessionId: z.guid(),
  model: fastSessionMessageInputShape.model,
  reasoningEffort: fastSessionMessageInputShape.reasoningEffort,
});
