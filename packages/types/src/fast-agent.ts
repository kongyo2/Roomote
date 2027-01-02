import { z } from 'zod';

import { BACKGROUND_AUTOMATION_KEYS } from './background-agents';

export const fastAgentSurfaces = [
  'slack',
  'discord',
  'teams',
  'telegram',
  'agentmail',
  'linear',
  'github',
  'gitlab',
  'bitbucket',
  'ado',
  'gitea',
  'automation',
  'web',
] as const;
export const fastAgentSurfaceSchema = z.enum(fastAgentSurfaces);

export type FastAgentSurface = z.infer<typeof fastAgentSurfaceSchema>;

export const fastAgentConversationOwnerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), userId: z.string().min(1) }),
  z.object({
    kind: z.literal('automation'),
    automationKey: z.enum(BACKGROUND_AUTOMATION_KEYS),
  }),
]);

export type FastAgentConversationOwner = z.infer<
  typeof fastAgentConversationOwnerSchema
>;

export const fastAgentReplyTargetSchema = z.object({
  channelId: z.string().min(1),
  threadId: z.string().min(1).optional(),
  serviceUrl: z.string().url().optional(),
});

export type FastAgentReplyTarget = z.infer<typeof fastAgentReplyTargetSchema>;

const fastAgentConversationIdentitySchema = {
  workspaceId: z.string().min(1),
  conversationId: z.string().min(1),
};

export const fastAgentConversationSchema = z.discriminatedUnion('surface', [
  z.object({
    surface: z.literal('slack'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('discord'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('teams'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('telegram'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('agentmail'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('linear'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('github'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('gitlab'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('bitbucket'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('ado'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('gitea'),
    ...fastAgentConversationIdentitySchema,
    replyTarget: fastAgentReplyTargetSchema,
  }),
  z.object({
    surface: z.literal('automation'),
    ...fastAgentConversationIdentitySchema,
  }),
  z.object({
    surface: z.literal('web'),
    ...fastAgentConversationIdentitySchema,
  }),
]);

export type FastAgentConversation = z.infer<typeof fastAgentConversationSchema>;

export const fastAgentSourceControlSurfaces = [
  'github',
  'gitlab',
  'bitbucket',
  'ado',
  'gitea',
] as const;

export type FastAgentSourceControlSurface =
  (typeof fastAgentSourceControlSurfaces)[number];

export type FastAgentSourceControlConversation = Extract<
  FastAgentConversation,
  { surface: FastAgentSourceControlSurface }
>;

export function isFastAgentSourceControlConversation(
  conversation: FastAgentConversation,
): conversation is FastAgentSourceControlConversation {
  return (fastAgentSourceControlSurfaces as readonly string[]).includes(
    conversation.surface,
  );
}

export type FastAgentCommunicationConversation = Extract<
  FastAgentConversation,
  { surface: 'slack' | 'discord' | 'teams' | 'telegram' | 'agentmail' }
>;

export function isFastAgentCommunicationConversation(
  conversation: FastAgentConversation,
): conversation is FastAgentCommunicationConversation {
  return (
    conversation.surface === 'slack' ||
    conversation.surface === 'discord' ||
    conversation.surface === 'teams' ||
    conversation.surface === 'telegram' ||
    conversation.surface === 'agentmail'
  );
}

export const fastAgentParentSchema = z.object({
  sessionId: z.guid(),
  conversation: fastAgentConversationSchema,
});

export type FastAgentParent = z.infer<typeof fastAgentParentSchema>;

export const FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE = 'human_follow_up' as const;

export const fastAgentSourceControlReplyTargetSchema = z.object({
  provider: z.enum(fastAgentSourceControlSurfaces),
  host: z.string().min(1),
  repositoryFullName: z.string().min(1),
  kind: z.enum(['pull', 'issues']),
  number: z.number().int().positive(),
  reviewCommentId: z.string().min(1).optional(),
  replyCommentId: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
});

export type FastAgentSourceControlReplyTarget = z.infer<
  typeof fastAgentSourceControlReplyTargetSchema
>;

export const fastAgentReactionExternalInputSchema = z.object({
  type: z.literal('reaction_added'),
  provider: z.enum(['slack', 'discord', 'teams', 'telegram']),
  reactions: z.array(
    z.object({ name: z.string().min(1), id: z.string().optional() }),
  ),
  reactor: z.object({
    externalUserId: z.string().min(1),
    displayName: z.string().optional(),
  }),
  message: z.object({
    workspaceId: z.string().min(1),
    channelId: z.string().min(1),
    messageId: z.string().min(1),
    threadId: z.string().optional(),
    text: z.string().optional(),
  }),
  eventId: z.string().min(1),
});

export type FastAgentReactionExternalInput = z.infer<
  typeof fastAgentReactionExternalInputSchema
>;

export const fastAgentPlatformEventKindSchema = z.enum([
  'delegated_task',
  'automation',
  'setup',
  'input_response',
  'scheduled_wakeup',
]);

export const fastAgentPlatformEventVisibilitySchema = z.enum([
  'optional',
  'required',
]);

export const fastAgentSetupTurnContextSchema = z.object({
  sessionId: z.string().min(1),
  fastConversationId: z.string().min(1),
  setupSnapshot: z.string().min(1),
  starterTaskOptions: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      description: z.string(),
    }),
  ),
});

export type FastAgentSetupTurnContext = z.infer<
  typeof fastAgentSetupTurnContextSchema
>;

const fastAgentHumanFollowUpEventBaseSchema = z.object({
  type: z.literal(FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE),
  eventId: z.string().min(1),
  currentMessageId: z.string().min(1),
  userId: z.string().min(1),
  question: z.string(),
  images: z.array(z.string()).optional(),
  attachmentTexts: z.array(z.string()).optional(),
  senderDisplayName: z.string().min(1).optional(),
  senderExternalId: z.string().min(1).optional(),
  delegatedTaskInitiator: z
    .object({
      kind: z.literal('automation'),
      key: z.enum(BACKGROUND_AUTOMATION_KEYS),
      actor: z
        .object({
          externalId: z.string(),
          displayName: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  delegatedTaskVisibleInTranscript: z.boolean().optional(),
  webFollowUp: z.boolean().optional(),
  directedAtRoomote: z.boolean().optional(),
  allowSilentAmbientReply: z.boolean().optional(),
  peerDirectedTurn: z.boolean().optional(),
  agentContext: z.string().min(1).optional(),
  activeTasks: z
    .array(
      z.object({
        taskId: z.string().min(1),
        title: z.string().optional(),
        status: z.string().optional(),
      }),
    )
    .optional(),
  deliveryConversation: fastAgentConversationSchema.optional(),
  sourceControlReplyTarget: fastAgentSourceControlReplyTargetSchema.optional(),
  input: z
    .object({
      type: z.literal('reaction'),
      externalInput: fastAgentReactionExternalInputSchema,
    })
    .optional(),
  turnSource: z.literal('platform_event').optional(),
  platformEventKind: fastAgentPlatformEventKindSchema.optional(),
  platformEventVisibility: fastAgentPlatformEventVisibilitySchema.optional(),
  setupSession: z.boolean().optional(),
  userActionAt: z.string().optional(),
  voiceMode: z.boolean().optional(),
  setupContext: fastAgentSetupTurnContextSchema.optional(),
});

export const fastAgentHumanFollowUpEventSchema =
  fastAgentHumanFollowUpEventBaseSchema.superRefine((event, ctx) => {
    if (
      event.question.trim().length > 0 ||
      event.images?.length ||
      event.attachmentTexts?.length
    ) {
      return;
    }

    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A human follow-up needs text or an attachment.',
      path: ['question'],
    });
  });

export type FastAgentHumanFollowUpEvent = z.infer<
  typeof fastAgentHumanFollowUpEventSchema
>;

type SetupEventFields = {
  turnSource?: string;
  platformEventKind?: string;
  userActionAt?: string;
};

export function isSetupOwnedEvent(
  event: Pick<SetupEventFields, 'turnSource' | 'platformEventKind'>,
): boolean {
  return (
    event.turnSource === 'platform_event' &&
    (event.platformEventKind === 'setup' ||
      event.platformEventKind === 'input_response')
  );
}

export function isClosedSetupEvent(
  event: SetupEventFields,
  closedAt: string | null,
): boolean {
  if (closedAt === null || !isSetupOwnedEvent(event)) {
    return false;
  }

  const answeredAfterClosing =
    event.userActionAt !== undefined &&
    Date.parse(event.userActionAt) > Date.parse(closedAt);

  return !answeredAfterClosing;
}

export type TaskReportConsumer = 'direct-user' | 'orchestrator';

export const taskReportConsumerSchema = z.enum(['direct-user', 'orchestrator']);

export function buildFastAgentChildTaskMetadata(parent: FastAgentParent): {
  communicationContextInherited: true;
  reportConsumer: 'orchestrator';
  fastAgentSessionId: string;
  fastAgentParent: FastAgentParent;
} {
  return {
    communicationContextInherited: true,
    reportConsumer: 'orchestrator',
    fastAgentSessionId: parent.sessionId,
    fastAgentParent: parent,
  };
}

export function buildFastAgentSessionAttachment(parent: FastAgentParent): {
  fastAgentSessionId: string;
  fastAgentParent: FastAgentParent;
} {
  return {
    fastAgentSessionId: parent.sessionId,
    fastAgentParent: parent,
  };
}

export function getFastAgentParentFromPayload(
  payload: unknown,
): FastAgentParent | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const parsed = z
    .object({ fastAgentParent: fastAgentParentSchema })
    .safeParse(payload);

  return parsed.success ? parsed.data.fastAgentParent : null;
}

export function getTaskReportConsumerFromPayload(
  payload: unknown,
): TaskReportConsumer {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const parsed = taskReportConsumerSchema.safeParse(
      (payload as Record<string, unknown>).reportConsumer,
    );
    if (parsed.success) {
      return parsed.data;
    }
  }

  return 'direct-user';
}
