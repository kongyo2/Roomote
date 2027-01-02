import type {
  DataVisualizationInput,
  FastAgentCapabilityOfferInput,
  FastAgentConversation,
  FastAgentReactionExternalInput as SharedFastAgentReactionExternalInput,
  ReasoningEffort,
} from '@roomote/types';

import type { TelegramTopicIconEmoji } from '../llm-task-title';

export {
  isFastAgentCommunicationConversation,
  type FastAgentConversation,
  type FastAgentSurface,
} from '@roomote/types';

export function getFastAgentConversationStorageWorkspaceId(
  conversation: Pick<FastAgentConversation, 'surface' | 'workspaceId'>,
): string {
  return conversation.surface === 'slack'
    ? conversation.workspaceId
    : `${conversation.surface}:${conversation.workspaceId}`;
}

export type FastAgentTurnSource = 'human' | 'platform_event';

export type FastAgentPlatformEventVisibility = 'optional' | 'required';

export type FastAgentPlatformEventHandling = 'default' | 'present_only';

export type FastAgentPlatformEventKind =
  | 'delegated_task'
  | 'automation'
  | 'setup'
  | 'input_response'
  | 'scheduled_wakeup';

export type FastAgentReactionExternalInput =
  SharedFastAgentReactionExternalInput;

export const FAST_AGENT_REACTION_INPUT_TYPE = 'reaction' as const;

export type FastAgentHumanInput =
  | { type: 'message' }
  | {
      type: typeof FAST_AGENT_REACTION_INPUT_TYPE;
      externalInput: FastAgentReactionExternalInput;
    };

export function buildFastAgentReactionExternalInputQuestion(
  input: FastAgentReactionExternalInput,
): string {
  return `<external_input>${JSON.stringify(input)}</external_input>`;
}

export type FastAgentSuggestedTask = {
  title: string;
  brief: string;
  environmentId?: string;
};

export type FastAgentReply = {
  purpose: 'ack' | 'progress' | 'closeout' | 'clarification';
  message: string;
  toolApproval?: import('@roomote/types').IntegrationToolApprovalMetadata;
  imageArtifactIds?: string[];
  videoArtifactIds?: string[];
  charts?: DataVisualizationInput[];
  suggestions?: FastAgentSuggestedTask[];
  kickoff?: boolean;
  taskNavigation?: boolean;
};

export type FastAgentReplyHandle = {
  messageId: string;
};

export type FastAgentReplyStream = {
  append: (text: string) => Promise<void>;
  finish: (reply: FastAgentReply) => Promise<FastAgentReplyHandle | undefined>;
  abort: () => Promise<void>;
};

export type FastAgentReaction = {
  name: string;
  purpose: 'ack' | 'closeout';
  messageId: string;
};

export type CreateFastAgentArtifact = (params: {
  path: string;
  content: string;
  contentType: string;
  artifactType: 'general' | 'plan';
}) => Promise<{
  id: string;
  path: string;
  version: number;
  artifactType: 'general' | 'plan';
  contentType: string;
  size: number;
  viewUrl: string;
  standaloneViewUrl: string;
}>;

export type LaunchFastAgentTask = (params: {
  prompt: string;
  images?: string[];
  environmentId: string | null;
  verifiesEnvironmentId?: string;
  preparesEnvironment?: boolean;
  branch?: string;
  launchIdempotencyKey?: string;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  parentSessionId: string;
  postKickoff: (task: {
    taskId: string;
    taskUrl?: string;
    taskLinkRendered?: boolean;
  }) => Promise<void>;
}) => Promise<
  | {
      success: true;
      taskId: string;
      taskUrl?: string;
      kickoffDelivered?: boolean;
    }
  | { success: false; error: string }
>;

export type RetryFastAgentTaskStart = () => Promise<
  { success: true; runId: number } | { success: false; error: string }
>;

export type FastAgentTurnActivity = {
  start: () => void;
  settle: (options?: { keepProcessing?: boolean }) => Promise<void>;
  dispose: () => Promise<void>;
  updateTitle?: (
    title: string | null,
    metadata?: {
      iconEmoji?: TelegramTopicIconEmoji | null;
      titleChanged?: boolean;
    },
  ) => void;
};

export type FastAgentMcpServerConfig = {
  url: string;
  headers: Record<string, string>;
  disabledTools?: string[];
  cacheRevision?: string;
  toolApprovalPolicyScope?: 'deployment' | 'personal';
};

export type FastAgentInputRequest = {
  requestId: string;
  preset?: FastAgentInputPreset;
  questions: Array<{
    id: string;
    header: string;
    question: string;
    isOther: boolean;
    isSecret: boolean;
    options?: Array<{ id?: string; label: string; description: string }>;
    multiple?: boolean;
  }>;
};

export type FastAgentInputPreset =
  | 'setup_source_control'
  | 'setup_starter_tasks'
  | 'setup_integrations';

export type FastAgentAutomationToolResult = {
  integrationId: string;
  toolName: string;
  result: string;
};

export type FastAgentAutomationLaunchCriteriaDecision = {
  decision: 'continue' | 'stop';
};

export type FastAgentTurnAdapter = {
  launchTask: LaunchFastAgentTask;
  createArtifact?: CreateFastAgentArtifact;
  assertTaskLaunch?: () => Promise<void>;
  evaluateAutomationLaunchCriteria?: (input: {
    findingsReport: string;
    rawToolResults: FastAgentAutomationToolResult[];
  }) => Promise<FastAgentAutomationLaunchCriteriaDecision>;
  prepareAutomationLaunch?: () => Promise<FastAgentConversation | void>;
  postReply: (reply: FastAgentReply) => Promise<FastAgentReplyHandle | void>;
  holdModelSwitchAnnouncements?: boolean;
  createReplyStream?: () => FastAgentReplyStream;
  replyStreamStartDelayMs?: number;
  replaceReply?: (
    handle: FastAgentReplyHandle,
    reply: FastAgentReply,
  ) => Promise<FastAgentReplyHandle | void>;
  postReaction?: (reaction: FastAgentReaction) => Promise<void>;
  activity?: FastAgentTurnActivity;
  retryTaskStart?: RetryFastAgentTaskStart;
  resolveMcpServerConfigs?: () => Promise<
    Record<string, FastAgentMcpServerConfig>
  >;
  requestUserInput?: (request: FastAgentInputRequest) => Promise<void>;
  notifyUserAttention?: (attention: {
    kind: 'result_ready' | 'input_needed';
    presentationKind: 'response' | 'error' | 'input';
    eventId: string;
    message?: string;
    manual: boolean;
  }) => Promise<void>;
  resolveUserInputPreset?: (
    preset: FastAgentInputPreset,
    setupIntegrationAnswers?: Record<string, { answers: string[] }>,
  ) => Promise<FastAgentInputRequest['questions']>;
  offerCapability?: (
    input: FastAgentCapabilityOfferInput,
  ) => Promise<FastAgentCapabilityOfferInput>;
  onWakeupCancelled?: (wakeupId: string) => void;
  onTurnSettled?: () => Promise<void>;
  requestDurableResume?: () => Promise<void>;
  requestDurableRetry?: (retryAt: Date) => Promise<void>;
};
