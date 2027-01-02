import EventEmitter from 'node:events';

import type {
  AcpMessage,
  AcpPersistedEnvelope,
  AcpRequestUserInputPayload,
  AcpRequestUserInputAnswers,
  AcpTurnCompletedEvent,
  TaskEnvVarRequestVariable,
  TaskEvent,
} from '@roomote/types';
import type {
  ModelFallbackTrigger,
  ReasoningEffort,
  TaskModelRole,
} from '@roomote/types';

export const TERMINAL_PROVIDER_ERROR_SAY = 'terminal_provider_error';

export const TaskCommandName = {
  StartNewTask: 'StartNewTask',
  CancelTask: 'CancelTask',
  CloseTask: 'CloseTask',
  ResumeTask: 'ResumeTask',
  SendMessage: 'SendMessage',
  RestoreQueuedMessages: 'RestoreQueuedMessages',
  DeleteQueuedMessage: 'DeleteQueuedMessage',
  PrioritizeQueuedMessage: 'PrioritizeQueuedMessage',
  ReorderQueuedMessage: 'ReorderQueuedMessage',
  AnswerUserInputRequest: 'AnswerUserInputRequest',
} as const;

export type TaskCommandName =
  (typeof TaskCommandName)[keyof typeof TaskCommandName];

export interface StartNewTaskCommand {
  commandName: typeof TaskCommandName.StartNewTask;
  data: {
    text: string;
    images?: string[];
    workflowPhase?: string;
    visibleInTranscript?: boolean;
    source?: string;
    userId?: string;
    userName?: string;
    userImageUrl?: string;
    clientMessageId?: string;
    configuration?: Record<string, unknown>;
    newTab?: boolean;
  };
}

export interface SendMessageCommand {
  commandName: typeof TaskCommandName.SendMessage;
  data: {
    text?: string;
    images?: string[];
    workflowPhase?: string;
    autoSteerWhenQueued?: boolean;
    queueOnly?: boolean;
    visibleInTranscript?: boolean;
    source?: string;
    userId?: string;
    userName?: string;
    userImageUrl?: string;
    clientMessageId?: string;
  };
}

export interface QueuedPromptMessageSnapshot {
  id: string;
  text: string;
  images?: string[];
  workflowPhase?: string;
  queueOnly?: boolean;
  visibleInTranscript?: boolean;
  userId?: string;
  userName?: string;
  userImageUrl?: string;
  clientMessageId?: string;
  source?: string;
  timestamp: number;
}

export function cloneQueuedPromptMessageSnapshot(
  queuedMessage: QueuedPromptMessageSnapshot,
): QueuedPromptMessageSnapshot {
  return {
    ...queuedMessage,
    ...(queuedMessage.images ? { images: [...queuedMessage.images] } : {}),
  };
}

export interface HarnessQueuedMessage {
  id: string;
  text: string;
  images?: string[];
  userName?: string;
  userImageUrl?: string;
  clientMessageId?: string;
  timestamp: number;
}

export interface RestoreQueuedMessagesCommand {
  commandName: typeof TaskCommandName.RestoreQueuedMessages;
  data: {
    queuedMessages: QueuedPromptMessageSnapshot[];
  };
}

export interface DeleteQueuedMessageCommand {
  commandName: typeof TaskCommandName.DeleteQueuedMessage;
  data: {
    id: string;
  };
}

export interface PrioritizeQueuedMessageCommand {
  commandName: typeof TaskCommandName.PrioritizeQueuedMessage;
  data: {
    id: string;
  };
}

export interface ReorderQueuedMessageCommand {
  commandName: typeof TaskCommandName.ReorderQueuedMessage;
  data: {
    id: string;
    targetId: string;
    position: 'before' | 'after';
  };
}

export interface AnswerUserInputRequestCommand {
  commandName: typeof TaskCommandName.AnswerUserInputRequest;
  data: {
    requestId: string;
    answers: AcpRequestUserInputAnswers;
    userId?: string;
  };
}

export interface CancelTaskAttribution {
  name?: string;
  source?: string;
}

export interface CancelTaskCommand {
  commandName: typeof TaskCommandName.CancelTask;
  data?: {
    cancelledBy?: CancelTaskAttribution;
  };
}

export interface CloseTaskCommand {
  commandName: typeof TaskCommandName.CloseTask;
}

export interface ResumeTaskCommand {
  commandName: typeof TaskCommandName.ResumeTask;
  data: string;
}

export type TaskCommand =
  | StartNewTaskCommand
  | SendMessageCommand
  | RestoreQueuedMessagesCommand
  | DeleteQueuedMessageCommand
  | PrioritizeQueuedMessageCommand
  | ReorderQueuedMessageCommand
  | AnswerUserInputRequestCommand
  | CancelTaskCommand
  | CloseTaskCommand
  | ResumeTaskCommand;

export function extractQueuedMessageId(command: TaskCommand): string | null {
  const data = (command as { data?: { id?: string } }).data;
  const id = data?.id;

  if (typeof id !== 'string' || id.trim().length === 0) {
    return null;
  }

  return id;
}

export function extractQueuedMessageMove(command: TaskCommand): {
  id: string;
  targetId: string;
  position: 'before' | 'after';
} | null {
  const data = (
    command as {
      data?: {
        id?: string;
        targetId?: string;
        position?: 'before' | 'after';
      };
    }
  ).data;

  const id = data?.id;
  const targetId = data?.targetId;
  const position = data?.position;

  if (typeof id !== 'string' || id.trim().length === 0) {
    return null;
  }

  if (typeof targetId !== 'string' || targetId.trim().length === 0) {
    return null;
  }

  if (position !== 'before' && position !== 'after') {
    return null;
  }

  return { id, targetId, position };
}

export interface HarnessPendingUserInputRequest extends AcpRequestUserInputPayload {
  ts: number;
}

export interface HarnessPendingEnvVarRequest {
  key: string;
  ts: number;
  variables: TaskEnvVarRequestVariable[];
}

export interface HarnessRestartRequest {
  reason: string;
  sessionId?: string;
  replayCommands?: TaskCommand[];
}

export interface HarnessCommandError {
  command: TaskCommand;
  error: unknown;
}

export type HarnessInferenceUsageCostSource = 'opencode_message' | 'missing';

export interface HarnessInferenceUsageEvent {
  sessionId: string;
  messageId: string;
  providerId?: string;
  modelId?: string;
  agent?: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  contextTokens: number;
  costMicroUsd: number;
  costSource: HarnessInferenceUsageCostSource;
  messageCreatedAt?: Date;
  messageCompletedAt?: Date;
}

export interface HarnessEvents {
  taskEvent: [event: TaskEvent];
  connected: [];
  disconnected: [];
  restartRequested: [request: HarnessRestartRequest];
  runtimeOutput: [event: AcpMessage];
  runtimePersistedEnvelope: [envelope: AcpPersistedEnvelope];
  runtimeTurnCompleted: [event: AcpTurnCompletedEvent];
  runtimeInferenceUsage: [event: HarnessInferenceUsageEvent];
  commandError: [error: HarnessCommandError];
  modelFallbackRequested: [
    request: {
      role: TaskModelRole;
      fromModelId: string;
      toModelId: string;
      toReasoningEffort: ReasoningEffort | null;
      errorSummary: string;
      trigger: ModelFallbackTrigger;
      sessionId?: string;
      agentType?: string;
    },
  ];
}

export interface Harness extends EventEmitter<HarnessEvents> {
  subscribe(listener: (event: TaskEvent) => void): () => void;

  subscribeRuntimeOutput(listener: (event: AcpMessage) => void): () => void;

  subscribeRuntimePersistedEnvelope(
    listener: (envelope: AcpPersistedEnvelope) => void,
  ): () => void;

  subscribeRuntimeTurnCompleted(
    listener: (event: AcpTurnCompletedEvent) => void,
  ): () => void;

  subscribeRuntimeInferenceUsage?(
    listener: (event: HarnessInferenceUsageEvent) => void,
  ): () => void;

  sendCommand(command: TaskCommand): boolean;

  subscribeCommandError?(
    listener: (error: HarnessCommandError) => void,
  ): () => void;

  get isConnected(): boolean;

  get supportsNativeTurnSteering(): boolean;

  getPendingUserInputRequests?(): HarnessPendingUserInputRequest[];

  getPendingEnvVarRequest?(): HarnessPendingEnvVarRequest | null;

  getQueuedMessages?(): HarnessQueuedMessage[];

  getCurrentWorkflowPhase?(): string | null;

  getQueuedMessageSnapshots?(): QueuedPromptMessageSnapshot[];

  dispose(): void;

  setCommandEnv?(env: Record<string, string>): void;

  getCommandEnv?(): Record<string, string>;

  requestReconnect?(options: {
    reason: string;
    replayCommands?: TaskCommand[];
    afterCurrentTurn?: boolean;
  }): Promise<void>;
}
