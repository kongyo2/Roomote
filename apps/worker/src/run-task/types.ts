import type {
  AcpRequestUserInputAnswers,
  AcpRequestUserInputPayload,
  AcpRequestUserInputResponsePayload,
  RunStatus,
  CommunicationProvider,
  EnvironmentConfig,
  RequestedWorkKind,
} from '@roomote/types';
import type { TaskRun, DequeuedTaskRun } from '@roomote/sdk/client';

import type {
  TaskPhase,
  TaskState,
} from '../sandbox-server/lib/harness-manager';

import type { WorkerEnv } from '../env';
import type { HarnessLogger } from '../logging';
import type { OnDemandRepository } from '../workspace/on-demand-repositories';
import type { RepoLocalSkill } from '../workspace/repo-local-skills';
import type {
  ActorMismatchPolicy,
  PrepareActorScopedTurnResult,
} from './prepare-actor-scoped-turn';

export type RunTaskContext = Record<string, unknown>;

export type EnvironmentSetupSettledOutcome =
  | { status: 'fulfilled'; warningMessages: string[] }
  | { status: 'rejected'; errorMessage: string };

export interface BackgroundEnvironmentSetupNotifier {
  readonly hasPendingBackgroundSetup: boolean;
  onSettled(listener: (outcome: EnvironmentSetupSettledOutcome) => void): void;
}

type TaskChannelBindings = Pick<
  DequeuedTaskRun['task'],
  'slackChannelId' | 'slackThreadTs' | 'linearSessionId'
> & {
  surface?: DequeuedTaskRun['task']['surface'];
  initiatorUserId?: DequeuedTaskRun['task']['initiatorUserId'];
  privacy?: DequeuedTaskRun['task']['privacy'];
  privateOwnerUserId?: DequeuedTaskRun['task']['privateOwnerUserId'];
};

type Todo = {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
};

export type CallbackEvent =
  | {
      type: 'turn_started';
      ts: number;
    }
  | {
      type: 'completion';
      text: string;
      ts: number;
      provisional?: boolean;
    }
  | {
      type: 'followup';
      question: string;
      suggestions: Array<string | { answer: string }>;
      ts: number;
    }
  | {
      type: 'request_user_input';
      request: AcpRequestUserInputPayload;
      ts: number;
    }
  | {
      type: 'request_user_input_response';
      response: AcpRequestUserInputResponsePayload;
      ts: number;
    }
  | {
      type: 'todo_update';
      todos: Todo[];
      ts: number;
    }
  | {
      type: 'reasoning';
      text: string;
      ts: number;
    }
  | {
      type: 'text';
      text: string;
      ts: number;
    }
  | {
      type: 'tool_action';
      usage: {
        action: string;
        details?: string;
        todoData?: { todos: Todo[] };
      };
      ts: number;
    }
  | {
      type: 'mcp_action';
      usage: {
        action: string;
        details?: string;
        todoData?: { todos: Todo[] };
      };
      ts: number;
    };

export type RunTaskCallbacks = {
  onStart?: (
    taskRun: TaskRun,
    taskId: string,
    context: RunTaskContext,
  ) => Promise<void>;
  onMessage?: (
    taskRun: TaskRun,
    taskId: string,
    event: CallbackEvent,
    context: RunTaskContext,
    deliveryContext?: CallbackDeliveryContext,
  ) => Promise<void>;
  onExit?: (
    taskRun: TaskRun,
    status: RunStatus,
    context: RunTaskContext,
  ) => Promise<void>;
  onStatus?: (
    taskRun: TaskRun,
    status: RunStatus,
    context: RunTaskContext,
  ) => Promise<void>;
};

export type CallbackDeliveryContext = {
  slackReplyTarget?: {
    slackTeamId: string;
    channel: string;
    threadTs: string;
    reactionsAllowed?: boolean;
  };
};

export type RunTaskOptions = {
  taskRun: DequeuedTaskRun['taskRun'];
  sourceControlToken?: DequeuedTaskRun['sourceControlToken'];
  envVars: Record<string, string | undefined>;
  userEnvVars?: Record<string, string | undefined>;
  workspacePath: string;
  usesSharedWorkspaceRoot?: boolean;
  repoPaths?: Record<string, string>;
  repoLocalSkills?: RepoLocalSkill[];
  onDemandRepositories?: OnDemandRepository[];
  workspaceReadinessWarnings?: string[];
  backgroundEnvironmentSetup?: BackgroundEnvironmentSetupNotifier;
  prompt?: string;
  harnessInstructions?: string;
  requestedWorkKind?: RequestedWorkKind | null;
  task?: TaskChannelBindings;
  orgAgentInstructions?: string;
  agentInstructions?: string;
  environmentConfig?: EnvironmentConfig;
  callbacks: RunTaskCallbacks;
  context: RunTaskContext;
  logger: HarnessLogger;
  cancelSignal?: AbortSignal;
  harnessSessionId?: string;
  workerEnv: WorkerEnv;
  skipExternalSleepAction?: boolean;
  keepaliveMsOverride?: number;
};

export type PollingIntervals = {
  cancelInterval: NodeJS.Timeout | undefined;
  slackMessageInterval: NodeJS.Timeout | undefined;
  slackMessageCleanup?: () => Promise<void>;
  communicationMessageIntervals?: Partial<
    Record<CommunicationProvider, NodeJS.Timeout>
  >;
  communicationMessageCleanups?: Partial<
    Record<CommunicationProvider, () => Promise<void>>
  >;
  linearMessageInterval: NodeJS.Timeout | undefined;
  linearMessageCleanup?: () => Promise<void>;
  githubTokenRefreshInterval: NodeJS.Timeout | undefined;
  taskFollowUpInterval?: NodeJS.Timeout;
};

export type RunTaskState = TaskState &
  PollingIntervals & {
    phase?: TaskPhase;
    isConnected?: boolean;
  };

export interface ListenerOptions {
  taskRun: DequeuedTaskRun['taskRun'];
  sourceControlTokenExpiresAt?: Date | string | null;
  task?: TaskChannelBindings;
  state: RunTaskState;
  logger: HarnessLogger;
  workingDirectory: string;
  cancelTask: () => void;
  sendPrompt: (options: {
    prompt: string;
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
  }) => Promise<boolean>;
  slackReplySatisfactionStateFile?: string;
  answerUserInputRequest: (options: {
    requestId: string;
    answers: AcpRequestUserInputAnswers;
    userId?: string;
  }) => boolean;
  prepareActorScopedTurn: (
    targetUserId?: string,
    options?: {
      allowMcpReconnect?: boolean;
      deferReconnectUntilTurnBoundary?: boolean;
      onMismatch?: ActorMismatchPolicy;
    },
  ) => Promise<PrepareActorScopedTurnResult>;
  getVisibleQueuedPromptCount?: () => number;
  drainTaskFollowUps?: () => Promise<void>;
}
