import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ModelMessage } from 'ai';
import { redactSecrets } from '@roomote/communication/redact-secrets';
import { addRemoteCustomMcpForFast } from '@roomote/sdk/server/add-remote-custom-mcp';
import { createFastSessionPlatformIssueReport } from '@roomote/sdk/server/platform-issue-reporting';
import {
  connectIntegrationForFast,
  listNativeIntegrationsForFast,
} from '@roomote/sdk/server/connect-integration';
import {
  listServiceCredentialApprovals,
  prepareServiceCredential,
} from '@roomote/sdk/server/service-credentials';
import {
  ACP_TOOL_KINDS,
  ACP_ENVELOPE_EVENT_TYPES,
  ACP_UI_TOOL_OUTPUT_MAX_CHARS,
  ALL_REPOSITORIES,
  BRAIN_MCP_ID,
  CHAT_CHANNEL_MESSAGES_TOOL,
  CHAT_DESTINATIONS_TOOL,
  CHAT_MESSAGE_CONTEXT_TOOL,
  CHAT_MESSAGE_SEND_TOOL_NAME,
  CHAT_REACTION_EMOJI_TOOL_NAME,
  FAST_EXECUTION,
  FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE,
  FAST_AGENT_MEMORY_FACT_MAX_CHARS,
  INFERENCE_PROVIDER_MAX_RETRIES,
  MCP_INTEGRATIONS,
  customMcpServerVisibilitySchema,
  NO_REPOSITORIES,
  ROOMOTE_MCP_ID,
  REASONING_EFFORT_VALUES,
  resolveTaskModelIdAlias,
  activeRunStatuses,
  buildInferenceProviderRecoveryPrompt,
  buildEnvironmentVerificationPrompt,
  buildDataVisualizationBlocks,
  dataVisualizationInputsSchema,
  fastAgentHumanFollowUpEventSchema,
  fastAgentCapabilityOfferInputSchema,
  formatErrorForLog,
  formatInferenceCreditsExhaustedMessage,
  formatSingleLineLog,
  manageWakeupsInputSchema,
  serviceCredentialPrepareSchema,
  serviceCredentialPrepareToolSchema,
  resolveInferenceProviderDisplayName,
  resolveInferenceProviderRetryDelayMs,
  isMemoryMcpServer,
  truncateAcpOutputText,
  type ReasoningEffort,
  type TaskModelOption,
  type RunStatus,
  INTEGRATION_TOOL_LOOKUP_TRUNCATED_GUIDANCE,
  INTEGRATION_TOOL_LOOKUP_NO_EXPOSED_TOOLS_GUIDANCE,
  INTEGRATION_TOOL_LOOKUP_NO_MATCH_GUIDANCE,
  parseDiscordMessagePermalink,
  parseSlackChannelPermalink,
  parseSlackMessagePermalink,
  platformIssueReportSchema,
  type EnvironmentRecipe,
  type IntegrationToolCandidate,
  type DataVisualizationInput,
  type FastAgentSurface,
  type FastAgentHumanFollowUpEvent,
  CALL_INTEGRATION_TOOL_TOOL,
  FIND_INTEGRATION_TOOLS_TOOL,
  LIST_REPOSITORIES_MAX_LIMIT,
  matchIntegrationTools,
  classifyModelFallbackTrigger,
  isRequestBoundInferenceError,
  formatTriedModelsText,
  getDisplayModelProviderId,
  MODEL_FALLBACK_NOTICE_PAYLOAD_KEY,
  MODEL_FALLBACK_PROVIDER_ERROR_RETRIES,
  readModelFallbackChain,
  resolveNextModelFallback,
  stripTriedModelsText,
} from '@roomote/types';
import {
  and,
  appendFastAgentMemory,
  asc,
  createChatInitiationOrder,
  db,
  eq,
  fastAgentParentEvents,
  claimSessionGoalContinuation,
  getSessionGoalForConversation,
  getDeploymentTaskModelOptions,
  isDeploymentExperimentEnabled,
  getSessionForFastConversation,
  getSessionForTask,
  getActiveRecipeVerificationTaskId,
  inArray,
  isBrainEnabled,
  isChatGptSubscriptionConnected,
  isPrivateSessionsExperimentEnabled,
  isNull,
  isXaiSubscriptionConnected,
  lt,
  markSessionGoalForConversation,
  or,
  releaseSessionGoalContinuation,
  createSessionStatusJudgmentRequest,
  settleSessionStatusJudgmentTurn,
  sql,
  touchSessionActivity,
  withEnvironmentVerificationRetryLock,
  resolveEffectiveModelRuntimeEnv,
  resolveSessionIntegrationToolAutoOwner,
} from '@roomote/db/server';
import { captureInstanceEvent } from '@roomote/telemetry/server';
import {
  buildFastSessionUrl,
  buildSelectedTaskSessionUrl,
} from '@roomote/communication';
import { Env } from '@roomote/env';
import { z } from 'zod';

import packageJson from '../../../../../package.json';

import { appendAttachmentTextsToPromptText } from '../../file-attachments';
import {
  ensureOwnTaskFollowThroughWakeup,
  ensureSessionGoalContinuationWakeup,
  cancelSessionGoalContinuationWakeups,
  handleManageWakeupsToolCall,
  normalizeManageWakeupsArgs,
} from '../session-wakeups';
import {
  buildSlackThreadPromptBlocks,
  wrapSlackMessage,
  wrapSlackThreadContext,
  type SlackThreadPromptMessage,
} from '../../utils';
import { resolveRoomoteReleaseVersion } from '../../release-version';
import {
  getActiveRepositoryCatalog,
  getAvailableEnvironments,
  listActiveRepositories,
  type RoutableEnvironment,
} from '../available-environments';
import { requireRecipeControlAdapter } from '../environment-recipes';
import {
  createEnvironmentRecipeCandidate,
  launchEnvironmentRecipeVerification,
  previewEnsureEnvironment,
} from './ensure-environment';
import {
  isCompatibleRecipeEnvironment,
  isRecipeEnvironmentBlockedFromLaunch,
} from './r-analysis-environment';
import {
  FAST_AGENT_MODEL_ROLE,
  FAST_RESPONDING_LEASE_MS,
  FAST_RESPONDING_LEASE_RENEW_MS,
} from './fast-agent-constants';
import { buildFastAgentUserContentBlocks } from './fast-agent-content-blocks';
import { buildFastAgentSystemPrompt } from './fast-agent-prompt';
import type { TaskCommunicationTriageHint } from './fast-agent-task-communication-triage';
import {
  inspectRAnalysisScript,
  parseRAttachmentText,
} from './r-analysis-preflight';
import {
  enqueueUserPersonalizationUpdate,
  resolveFastAgentPersonalizationContext,
} from '../user-personalization';
import {
  appendFastAgentVisibleMessages,
  getActiveFastAgentTasks,
  getOrCreateFastAgentSession,
  setFastAgentOpenCodeSession,
  upsertFastAgentMessage,
  type FastAgentActiveTask,
} from './fast-agent-session';
import { saveFastAgentPostTurnMemory } from './fast-agent-post-turn-memory';
import { refreshFastAgentSessionTitleWithRetry } from './session-title-refresh-job';
import {
  classifyNonTaskInferenceError,
  FAST_AGENT_SESSION_PERMISSIONS,
  FAST_AGENT_SESSION_TOOL_FILTER,
  generateTrackedNonTaskText,
  generateTrackedNonTaskTextInOpenCodeSession,
  isNonTaskImageInputUnsupportedError,
  isNonTaskOpenCodePromptTimeoutError,
  isNonTaskOpenCodeSessionNotFoundError,
  isNonTaskOpenCodeSessionValidationError,
  NonTaskInputModalityUnsupportedError,
  NonTaskOpenCodePromptTimeoutError,
  NON_TASK_INFERENCE_SURFACES,
  resolveNonTaskInputModalityDelivery,
  type NonTaskInputModalityDelivery,
  type NonTaskPromptFile,
  type NonTaskProviderRetryEvent,
  type NonTaskOpenCodeCompletedMessage,
  type NonTaskOpenCodeAssistantMessage,
  type NonTaskOpenCodeAssistantText,
  type NonTaskOpenCodeNativeSteer,
  type NonTaskOpenCodeTaskPart,
} from '../non-task-provider-usage';
import { fastAgentOpenCodeSessionManager } from './fast-agent-opencode-session';
import {
  createFastAgentReplyStreamPublisher,
  createFastAgentReplyTextTracker,
} from './fast-agent-reply-stream';
import { createFastAgentSurfaceReplyStreamer } from './fast-agent-surface-reply-stream';
import { RemoteFastAgentSettingsSkillSource } from './fast-agent-settings-skill-source';
import {
  createFastAgentPromptSkillCatalogSources,
  loadFastAgentPromptSkillCatalog,
} from './fast-agent-prompt-skill-catalog';
import { RemoteFastAgentInstanceSkillSource } from './fast-agent-instance-skill-source';
import { buildFastAgentExplicitSkillInvocationContext } from './fast-agent-skill-invocation';
import {
  findFastAgentUnresolvedRequest,
  INTERRUPTED_INFERENCE_RETRY_MESSAGE,
  findFastAgentActiveInferenceRetryNotice,
  findFastAgentRepliesBeforeHumanPrompt,
  findRecentFastAgentToolResults,
  listRecentFastAgentHumanUserPromptTexts,
  listFastAgentModelRequestDialogue,
  persistFastAgentModelAuthorizationSnapshot,
  loadFastAgentModelAuthorizationSnapshot,
  claimFastAgentHumanFollowUpSteers,
  markFastAgentDurableTurnDelivered,
  markFastAgentInferenceRetryNoticeInterruption,
  releaseFastAgentDurableTurnClaim,
  releaseFastAgentHumanFollowUpSteerClaims,
  renewFastAgentDurableTurnClaim,
  revokeFastAgentDurableTurnReplay,
  scheduleFastAgentDurableTurnRetry,
  reconcileFastAgentInferenceRetryNotices,
  renewFastSessionRespondingLease,
  type FastAgentInterruptionReason,
  type FastAgentTurnAttemptReply,
  type FastAgentTurnAttemptSummary,
  type FastAgentUnresolvedRequest,
  type FastAgentModelSelection,
  loadFastAgentModelFallbackOrigin,
  INFERENCE_RETRY_STATE_METADATA_KEY,
  type FastAgentInferenceRetryState,
  loadFastAgentTurnAttemptSummary,
  restoreFastAgentConversationModel,
  switchFastAgentConversationModel,
} from './fast-agent-conversation-repository';
import {
  bindFastAgentNativeToolExecutor,
  createFastAgentSpillTurnBudget,
  bindFastAgentMcpToolExecutor,
  FAST_AGENT_NATIVE_TOOL_NAMES,
  getFastAgentNativeToolRuntime,
  mountFastAgentIntegrationOnCodeModeServer,
  type FastAgentMcpToolCall,
  type FastAgentNativeToolCall,
} from './fast-agent-native-tool-bridge';
import {
  buildFastAgentCodeModeServerNames,
  getFastAgentNativeAcpKind,
  isFastAgentNativeIntegration,
} from './fast-agent-tool-policy';
import {
  createFastAgentToolApprovalBridge,
  isFastAgentApprovalChatSurface,
  resolveFastAgentToolApprovalSession,
  integrationToolApprovalRulesToConfig,
  resolveFastAgentToolApprovalRules,
  shouldDisposeInstanceForToolConfig,
} from './fast-agent-tool-approvals';
import {
  resolveFastAgentToolApprovalSessionUserMessages,
  resolveFastAgentToolApprovalUserRequest,
} from './fast-agent-tool-approval-context';
import {
  callFastAgentIntegration,
  clearFastAgentIntegrationToolCache,
  listFastAgentIntegrations,
  type FastAgentIntegration,
} from './fast-agent-integration-broker';
import { McpToolCallError } from '../mcp-tool-client';
import { describeUnknownIntegrationArguments } from './fast-agent-integration-args';
import {
  cancelFastAgentTask,
  launchFastAgentPrReview,
  sendFastAgentTaskMessage,
  stopFastAgentTask,
} from './fast-agent-tasks';
import { FastAgentTaskMessageGuard } from './fast-agent-task-message-guard';
import { getFastAgentUserIdentity } from './fast-agent-user-identity';
import { FastAgentTurnDiagnostics } from './fast-agent-turn-diagnostics';
import {
  FastAgentProcessShutdownError,
  FastAgentSessionStoppedError,
  FastAgentTurnLockLostError,
  markFastAgentShutdownCloseoutPending,
  markFastAgentShutdownCloseoutSettled,
  registerFastAgentTurnActivity,
} from './fast-agent-turn-lock';
import {
  captureFastAgentInferenceAttemptOutcome,
  captureFastAgentInferenceContext,
  captureFastAgentCapabilityOffer,
  type FastAgentPromptKind,
} from './fast-agent-context-telemetry';
import { RemoteFastAgentRepositorySkillSource } from './fast-agent-repository-skill-source';
import { resolveFastAgentLaunchModel } from './fast-agent-launch-model';
import {
  snapshotModelRequestDialogue,
  type ModelRequestMessage,
} from './fast-agent-model-authorization';
import { FastAgentSkillStore } from './fast-agent-skill-store';
import {
  FAST_AGENT_REACTION_INPUT_TYPE,
  type FastAgentConversation,
  type FastAgentAutomationToolResult,
  type FastAgentHumanInput,
  type FastAgentInputPreset,
  isFastAgentCommunicationConversation,
  type FastAgentPlatformEventHandling,
  type FastAgentPlatformEventKind,
  type FastAgentPlatformEventVisibility,
  type FastAgentReply,
  type FastAgentReplyHandle,
  type FastAgentTurnAdapter,
  type FastAgentTurnSource,
} from './fast-agent-conversation';
import { prepareShowWidget } from '../show-widget';
import { decodeInferenceErrorEnvelope } from '../inference-error-envelope';
import {
  formatFastAgentStorageFullMessage,
  inspectFastAgentStorageFullError,
  isFastAgentStorageFullError,
  wrapFastAgentStorageFullError,
} from './fast-agent-storage-diagnostics';

const LEGACY_SLACK_REACTION_TOOL = 'add_reaction_to_slack_message';

function selectFastRoomoteChannelTools(options: {
  integrations: FastAgentIntegration[];
  conversation: FastAgentConversation;
  currentMessageReactable: boolean;
}): FastAgentIntegration[] {
  const slackConversation = options.conversation.surface === 'slack';
  return options.integrations.map((integration) =>
    integration.id === ROOMOTE_MCP_ID
      ? {
          ...integration,
          tools: integration.tools.filter(({ name }) => {
            if (name === LEGACY_SLACK_REACTION_TOOL) return false;
            if (name === CHAT_REACTION_EMOJI_TOOL_NAME) {
              return slackConversation && options.currentMessageReactable;
            }
            return true;
          }),
        }
      : integration,
  );
}

export type FastAgentThreadMessage = SlackThreadPromptMessage;

const chatReplyArgsSchema = z.object({
  message: z.string().trim().min(1).optional(),
  purpose: z.enum(['ack', 'progress', 'closeout', 'clarification']),
  imageArtifactIds: z.array(z.string()).optional(),
  videoArtifactIds: z.array(z.string()).optional(),
  charts: dataVisualizationInputsSchema.optional(),
  suggestions: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(140),
        brief: z.string().trim().min(1).max(2000),
        environmentId: z.string().trim().min(1).optional(),
      }),
    )
    .max(10)
    .optional(),
});

const chatReactionArgsSchema = z.object({
  name: z.string().trim().min(1),
  purpose: z.enum(['ack', 'closeout']),
});
const updatePersonalizationArgsSchema = z.object({
  preference: z.string().trim().min(1).max(500),
  confidence: z.enum(['explicit', 'inferred']),
});
const showWidgetArgsSchema = z.object({
  html: z.string(),
  title: z.string().optional(),
  css: z.string().optional(),
  height: z.number().optional(),
  textFallback: z.string().optional(),
});
const createArtifactArgsSchema = z.object({
  path: z.string().trim().min(1).max(255),
  content: z.string().min(1).max(131_072),
  contentType: z.string().trim().min(1).max(200).optional(),
  artifactType: z.enum(['general', 'plan']).optional().default('general'),
});
const FAST_AGENT_DEFAULT_SLACK_HISTORY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const FAST_AGENT_REPLY_TEXT_SETTLE_TIMEOUT_MS = 750;
const FAST_AGENT_REPLY_TEXT_SETTLE_POLL_MS = 25;
const FAST_AGENT_EMPTY_REPLY_ERROR =
  'Write the reply as assistant text before calling send_chat_reply, or pass it as "message".';
const FAST_AGENT_CANONICAL_TOOL_OUTPUT_MAX_CHARS = 50_000;
const FAST_AGENT_HUMAN_STEER_MAX_MESSAGES = 16;
const FAST_AGENT_HUMAN_STEER_QUERY_LIMIT =
  FAST_AGENT_HUMAN_STEER_MAX_MESSAGES + 1;
const FAST_AGENT_HUMAN_STEER_MAX_TEXT_BYTES = 64 * 1024;
const FAST_AGENT_HUMAN_STEER_MAX_FILES = 16;
const FAST_AGENT_HUMAN_STEER_MAX_FILE_BYTES = 24 * 1024 * 1024;

const fastAgentToolConfigStates = new Map<
  string,
  { fingerprint: string; confirmed: boolean }
>();

function buildFastAgentNativeSteerMessageId(
  rowId: string,
  createdAt: Date,
): string {
  const sortable =
    (BigInt(createdAt.getTime()) * BigInt(0x1000)) &
    ((BigInt(1) << BigInt(48)) - BigInt(1));
  const suffix = rowId.replaceAll('-', '').slice(0, 14);
  return `msg_${sortable.toString(16).padStart(12, '0')}${suffix}`;
}

async function getPendingFastAgentHumanFollowUps(
  sessionId: string,
  excludedEventId?: string,
) {
  const now = new Date();
  return db.query.fastAgentParentEvents.findMany({
    where: and(
      eq(fastAgentParentEvents.conversationId, sessionId),
      isNull(fastAgentParentEvents.deliveredAt),
      isNull(fastAgentParentEvents.discardedAt),
      or(
        isNull(fastAgentParentEvents.claimedUntil),
        lt(fastAgentParentEvents.claimedUntil, now),
      ),
      isNull(fastAgentParentEvents.admission),
      sql`${fastAgentParentEvents.event} ->> 'type' = ${FAST_AGENT_HUMAN_FOLLOW_UP_EVENT_TYPE}`,
      ...(excludedEventId
        ? [
            sql`${fastAgentParentEvents.event} ->> 'eventId' <> ${excludedEventId}`,
          ]
        : []),
    ),
    orderBy: [
      asc(fastAgentParentEvents.createdAt),
      asc(fastAgentParentEvents.id),
    ],
    limit: FAST_AGENT_HUMAN_STEER_QUERY_LIMIT,
  });
}

async function markFastAgentHumanFollowUpsDelivered(
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;

  await db
    .update(fastAgentParentEvents)
    .set({ deliveredAt: new Date(), lastError: null, updatedAt: new Date() })
    .where(
      and(
        inArray(fastAgentParentEvents.id, ids),
        isNull(fastAgentParentEvents.deliveredAt),
        isNull(fastAgentParentEvents.discardedAt),
      ),
    );
}

async function setFastSessionResponding(
  fastConversationId: string,
  responding: boolean,
  isOwnershipCurrent?: () => boolean,
): Promise<void> {
  const session = await getSessionForFastConversation(db, fastConversationId);
  if (!session) return;
  if (isOwnershipCurrent && !isOwnershipCurrent()) return;
  await touchSessionActivity(db, session.id, Math.floor(Date.now() / 1000), {
    respondingUntil: responding
      ? new Date(Date.now() + FAST_RESPONDING_LEASE_MS)
      : null,
  });
}

async function beginFastTurnStatusJudgment(
  fastConversationId: string,
  turnId: string,
): Promise<void> {
  const session = await getSessionForFastConversation(db, fastConversationId);
  if (!session) return;
  await createSessionStatusJudgmentRequest(db, {
    sessionId: session.id,
    sourceEventId: turnId,
    sourceKind: 'fast_turn',
    state: 'awaiting_settlement',
  });
}

async function settleFastTurnStatusJudgment(
  fastConversationId: string,
  turnId: string,
  visible: boolean,
): Promise<void> {
  const session = await getSessionForFastConversation(db, fastConversationId);
  if (!session) return;
  await settleSessionStatusJudgmentTurn(db, {
    sessionId: session.id,
    sourceEventId: turnId,
    visible,
  });
}

function buildFastAgentTurnId({
  currentMessageId,
}: {
  currentMessageId?: string;
}): string {
  if (currentMessageId) return currentMessageId;
  return `fallback:${randomUUID()}`;
}

function serializeFastAgentToolOutput(result: unknown): {
  output: string;
  truncated: boolean;
} {
  const output = stringifyFastAgentToolOutput(result);

  const { text, truncation } = truncateAcpOutputText(
    output,
    FAST_AGENT_CANONICAL_TOOL_OUTPUT_MAX_CHARS,
  );
  return { output: text, truncated: truncation !== null };
}

function stringifyFastAgentToolOutput(result: unknown): string {
  let output: string;
  try {
    output = JSON.stringify(result, null, 2) ?? String(result);
  } catch {
    output = String(result);
  }
  return output;
}

function getFastAgentDefaultSlackHistoryOldest(latest?: string): string {
  const numericLatest =
    latest && /^\d+(?:\.\d+)?$/.test(latest) ? Number(latest) : Number.NaN;
  const latestMs = Number.isFinite(numericLatest)
    ? numericLatest * 1000
    : latest
      ? Date.parse(latest)
      : Date.now();

  return new Date(
    (Number.isFinite(latestMs) ? latestMs : Date.now()) -
      FAST_AGENT_DEFAULT_SLACK_HISTORY_LOOKBACK_MS,
  ).toISOString();
}
const launchTaskArgsSchema = z.object({
  prompt: z.string().trim().min(1),
  environmentId: z.string().trim().min(1).nullable().optional(),
  model: z.string().trim().min(1).nullable().optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable().optional(),
  includeAttachments: z.boolean().optional().default(false),
  mode: z
    .enum(['standard', 'environment_setup', 'environment_verification'])
    .optional()
    .default('standard'),
});

const automationLaunchCriteriaArgsSchema = z.object({
  findingsReport: z.string().trim().min(1).max(12_000),
});

const ensureEnvironmentArgsSchema = z.object({
  action: z.enum(['preview', 'create']),
  type: z.enum(['r-bioconductor']),
  packages: z.array(z.string().min(1)).min(1),
  name: z.string().trim().min(1).max(100),
  purpose: z.string().trim().min(1).max(500),
  proposalFingerprint: z.string().optional(),
});

const reviewPullRequestArgsSchema = z.object({
  repository: z.string().trim().min(1).optional(),
  pullRequestNumber: z.number().int().positive().optional(),
  model: z.string().trim().min(1).nullable().optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable().optional(),
  kickoffMessage: z.string().trim().min(1),
});

function getConversationPullRequestTarget(conversation: {
  surface: string;
  workspaceId: string;
  conversationId: string;
}): { repository: string; pullRequestNumber: number } | null {
  const sourceControlSurfaces = new Set([
    'github',
    'gitlab',
    'bitbucket',
    'ado',
    'gitea',
  ]);
  if (!sourceControlSurfaces.has(conversation.surface)) {
    return null;
  }
  const match = /^pull\/(\d+)$/.exec(conversation.conversationId);
  if (!match) {
    return null;
  }
  const [, ...repositoryParts] = conversation.workspaceId.split('/');
  if (repositoryParts.length < 2) {
    return null;
  }
  return {
    repository: repositoryParts.join('/'),
    pullRequestNumber: Number(match[1]),
  };
}
const taskMessageArgsSchema = z.object({
  taskId: z.string().trim().min(1).nullable().optional(),
  message: z.string().trim().min(1),
  includeAttachments: z.boolean().optional().default(false),
});
const taskIdArgsSchema = z.object({
  taskId: z.string().trim().min(1).nullable().optional(),
});
const stopTaskArgsSchema = taskIdArgsSchema.extend({
  userInitiated: z.boolean(),
});
const manageGoalArgsSchema = z.object({
  action: z.enum(['get', 'complete', 'blocked', 'canceled']),
  reason: z.string().trim().min(1).optional(),
});
const ignoreEventArgsSchema = z.object({ reason: z.string().trim().min(1) });
const findIntegrationToolsArgsSchema = z.object(
  FIND_INTEGRATION_TOOLS_TOOL.inputSchema,
);
const listRepositoriesArgsSchema = z.object({
  query: z.string().trim().nullable().optional(),
  offset: z.number().int().nonnegative().nullable().optional(),
  limit: z
    .number()
    .int()
    .positive()
    .max(LIST_REPOSITORIES_MAX_LIMIT)
    .nullable()
    .optional(),
});
const inspectImagesArgsSchema = z.object({
  question: z.string().min(1),
  imageIds: z.array(z.string().min(1)).nullable().optional(),
});
const callIntegrationToolArgsSchema = z.object(
  CALL_INTEGRATION_TOOL_TOOL.inputSchema,
);

function findFastAgentIntegrationTools(
  integrations: FastAgentIntegration[],
  args: z.infer<typeof findIntegrationToolsArgsSchema>,
): {
  tools: IntegrationToolCandidate[];
  truncated: boolean;
  availableToolCount: number;
  unknownIntegration: boolean;
} {
  if (
    args.integrationId &&
    !integrations.some((integration) => integration.id === args.integrationId)
  ) {
    return {
      tools: [],
      truncated: false,
      availableToolCount: 0,
      unknownIntegration: true,
    };
  }
  const candidates = integrations.flatMap((integration) =>
    integration.tools.map((tool) => ({
      integrationId: integration.id,
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      ...(tool.inputSchema !== undefined
        ? { inputSchema: tool.inputSchema }
        : {}),
    })),
  );
  return {
    ...matchIntegrationTools(candidates, args),
    unknownIntegration: false,
  };
}
const saveMemoryArgsSchema = z.object({
  memory: z.string().trim().min(1).max(FAST_AGENT_MEMORY_FACT_MAX_CHARS),
});
const requestUserInputQuestionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  header: z.string().trim().min(1).max(60).optional().default('Question'),
  question: z.string().trim().min(1).max(500),
  isOther: z.boolean().optional().default(false),
  isSecret: z.boolean().optional().default(false),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(140),
        description: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .optional()
          .default('Select this option.'),
      }),
    )
    .min(1)
    .max(12)
    .optional(),
  multiple: z.boolean().optional(),
});
const fastAgentInputPresetSchema = z.enum([
  'setup_source_control',
  'setup_starter_tasks',
  'setup_integrations',
]);
const setupIntegrationAnswersSchema = z.record(
  z.string(),
  z.object({ answers: z.array(z.string()) }),
);
const requestUserInputArgsSchema = z.preprocess(
  (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;

    const input = raw as Record<string, unknown>;
    if (
      input.preset === 'setup_source_control' ||
      input.preset === 'setup_starter_tasks'
    ) {
      return { preset: input.preset };
    }
    if (input.preset === 'setup_integrations') {
      return {
        preset: input.preset,
        ...(input.setupIntegrationAnswers !== undefined &&
        input.setupIntegrationAnswers !== null &&
        !Array.isArray(input.setupIntegrationAnswers)
          ? { setupIntegrationAnswers: input.setupIntegrationAnswers }
          : {}),
      };
    }
    const {
      preset,
      setupIntegrationAnswers: _setupIntegrationAnswers,
      ...rest
    } = input;
    return {
      ...rest,
      ...(preset !== null && preset !== undefined ? { preset } : {}),
    };
  },
  z
    .object({
      questions: z
        .array(requestUserInputQuestionSchema)
        .min(1)
        .max(4)
        .optional(),
      preset: fastAgentInputPresetSchema.optional(),
      setupIntegrationAnswers: setupIntegrationAnswersSchema.optional(),
    })
    .refine(
      (args) =>
        args.setupIntegrationAnswers === undefined ||
        args.preset === 'setup_integrations',
      'setupIntegrationAnswers is only available with setup_integrations.',
    )
    .transform(
      (
        args,
      ):
        | {
            preset: FastAgentInputPreset;
            setupIntegrationAnswers?: z.output<
              typeof setupIntegrationAnswersSchema
            >;
          }
        | { questions: z.output<typeof requestUserInputQuestionSchema>[] }
        | null =>
        args.preset
          ? {
              preset: args.preset,
              ...(args.setupIntegrationAnswers !== undefined
                ? { setupIntegrationAnswers: args.setupIntegrationAnswers }
                : {}),
            }
          : args.questions
            ? { questions: args.questions }
            : null,
    ),
);

function normalizeThreadText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function resolveFastAgentChatLookupProvider(
  args: Record<string, unknown>,
  conversation: FastAgentConversation,
): 'slack' | 'discord' | undefined {
  if (args.provider === 'slack' || args.provider === 'discord') {
    return args.provider;
  }

  for (const reference of [args.messageLink, args.channel]) {
    if (typeof reference !== 'string') continue;
    if (
      parseSlackMessagePermalink(reference) ||
      parseSlackChannelPermalink(reference)
    ) {
      return 'slack';
    }
    if (parseDiscordMessagePermalink(reference)) return 'discord';
  }

  return conversation.surface === 'slack' || conversation.surface === 'discord'
    ? conversation.surface
    : undefined;
}

export const FAST_AGENT_INFERENCE_MAX_RETRIES = INFERENCE_PROVIDER_MAX_RETRIES;
export const FAST_AGENT_TRANSIENT_INFERENCE_MAX_RETRIES = 6;
const FAST_AGENT_RETRYABLE_INFERENCE_MAX_DELAY_MS = 60_000;
const FAST_AGENT_SILENT_RECOVERY_WINDOW_MS = 30_000;
export const FAST_AGENT_MAX_INFERENCE_RETRIES_PER_TURN = 12;
export const FAST_AGENT_DURABLE_RETRY_HORIZON_MS = 15 * 60_000;
export const FAST_AGENT_DURABLE_RETRY_MAX_PARKS = 30;
const FAST_AGENT_DURABLE_RETRY_IMMEDIATE_PARK_WAIT_MS = 10_000;
const FAST_AGENT_DURABLE_RETRY_PARK_BASE_DELAY_MS = 2_000;
const FAST_AGENT_DURABLE_RETRY_PARK_MAX_DELAY_MS = 60_000;
const FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS = 5 * 60_000;
const FAST_AGENT_IMAGE_INSPECTION_TIMEOUT_MS = 2 * 60_000;
const FAST_AGENT_IMAGE_INSPECTION_SYSTEM_PROMPT = [
  'You are Roomote visual information extraction support for a chat assistant that cannot view images itself.',
  'Inspect the attached image(s) and answer the question with concise factual observations the assistant can rely on as evidence: visible text, UI state, layout, colors, charts, diagrams, error messages, and any detail relevant to the question.',
  'If the visual evidence is ambiguous, say what is uncertain and what would disambiguate it. Do not speculate beyond what is visible, do not address the end user directly, and do not make product decisions.',
].join('\n');

type FastAgentImageDelivery =
  | NonTaskInputModalityDelivery
  | { delivery: 'unsupported' };

function formatFastAgentImageAttachmentList(
  entries: Array<{ id: string; file: NonTaskPromptFile }>,
): string {
  return entries.map(({ id, file }) => `${id} (${file.mime})`).join(', ');
}

function buildFastAgentImageNotice(
  entries: Array<{ id: string; file: NonTaskPromptFile }>,
  delivery: FastAgentImageDelivery,
): string {
  const attachments = formatFastAgentImageAttachmentList(entries);
  if (delivery.delivery === 'unsupported') {
    return `[Image attachments: ${attachments}. No configured model accepts image input, so they cannot be viewed in this conversation. Tell the user plainly that the image could not be viewed and answer from the text only.]`;
  }
  return `[Image attachments: ${attachments}. The current model cannot view images, so they are not shown here. Call inspect_images with a targeted question (and these IDs when only some apply) so Roomote's image-capable model describes them before answering about their contents. Never claim to have seen them yourself.]`;
}

function buildFastAgentImageInspectionPrompt(
  question: string,
  entries: Array<{ id: string; file: NonTaskPromptFile }>,
): string {
  return [
    `Attached image(s), in order: ${formatFastAgentImageAttachmentList(entries)}.`,
    '',
    'Question from the assistant:',
    question,
  ].join('\n');
}

const FAST_AGENT_TRANSIENT_RETRY_JITTER_RATIO = 0.2;
const FAST_AGENT_PROVIDER_RECOVERY_PROMPT =
  buildInferenceProviderRecoveryPrompt({ protectCompletedSideEffects: true });

type FastAgentInferenceFailure = ReturnType<
  typeof classifyNonTaskInferenceError
>;

type FastAgentInferenceRetryNotice = {
  failure: FastAgentInferenceFailure;
  attemptNumber: number;
  maxAttempts?: number;
  delayMs?: number;
  freshSession?: boolean;
};

type FastAgentInferenceRetryOptions = {
  canRetry?: (error: unknown, failure: FastAgentInferenceFailure) => boolean;
  retryRejection?: (
    error: unknown,
    failure: FastAgentInferenceFailure,
  ) => boolean;
  prepareRetry?: () => Promise<void> | void;
  deferRetry?: (
    notice: FastAgentInferenceRetryNotice & { inProcessAttempt: number },
  ) => Promise<Date | null>;
  consumeRetryBudgetReset?: () => boolean;
  signal?: AbortSignal;
  switchToFallback?: (
    error: unknown,
    failure: FastAgentInferenceFailure,
    retriesUsed: number,
  ) => Promise<boolean>;
};

class FastAgentTurnClosedError extends Error {
  constructor() {
    super('The Fast turn delivered its closeout.');
    this.name = 'FastAgentTurnClosedError';
  }
}

export class FastAgentDurableRetryScheduledError extends Error {
  constructor(public readonly retryAt: Date) {
    super(
      `Fast turn parked for a durable inference retry at ${retryAt.toISOString()}.`,
    );
    this.name = 'FastAgentDurableRetryScheduledError';
  }
}

export function findFastAgentDurableRetryScheduledError(
  error: unknown,
): FastAgentDurableRetryScheduledError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (current instanceof FastAgentDurableRetryScheduledError) return current;
    if (typeof current !== 'object') return null;
    const record = current as { cause?: unknown; providerError?: unknown };
    current = record.cause ?? record.providerError;
  }
  return null;
}

class FastAgentInferenceError extends Error {
  public readonly detail: string | undefined;
  public earlierModelMayRecover = false;

  constructor(
    public readonly failure: FastAgentInferenceFailure,
    cause: unknown,
  ) {
    super(
      `Fast mode inference failed (${failure.reason}): ${formatErrorForLog(cause)}`,
      { cause },
    );
    this.name = 'FastAgentInferenceError';
    this.detail = describeInferenceErrorForUser(cause);
  }
}

const TERMINAL_INFERENCE_FAILURE_REASONS: ReadonlySet<string> = new Set([
  'invalid_credentials',
  'insufficient_credits',
  'model_unavailable',
  'content_filter',
]);

function isTerminalInferenceFailure({
  failure,
  earlierModelMayRecover,
}: FastAgentInferenceError): boolean {
  return (
    !earlierModelMayRecover &&
    !failure.retryable &&
    TERMINAL_INFERENCE_FAILURE_REASONS.has(failure.reason)
  );
}

function normalizePlatformFailureText(text: string): string {
  const [beforeProvider, afterProvider] =
    formatInferenceCreditsExhaustedMessage('{provider}').split('{provider}');
  const comparable = stripTriedModelsText(text);
  return comparable.startsWith(beforeProvider!) &&
    comparable.endsWith(afterProvider!)
    ? formatInferenceCreditsExhaustedMessage()
    : comparable;
}

export function findTerminalFastAgentInferenceFailure(
  error: unknown,
): FastAgentInferenceFailure | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (current instanceof FastAgentInferenceError) {
      return isTerminalInferenceFailure(current) ? current.failure : null;
    }
    if (typeof current !== 'object') return null;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

const FAST_AGENT_INFERENCE_DETAIL_MAX_CHARS = 200;

function describeInferenceErrorForUser(error: unknown): string | undefined {
  let statusCode: number | undefined;
  let message: string | undefined;
  for (const record of decodeInferenceErrorEnvelope(error, 'display')) {
    if (typeof record === 'string') continue;
    if (statusCode === undefined) {
      const candidate = record.statusCode ?? record.status;
      if (typeof candidate === 'number' && candidate >= 100) {
        statusCode = candidate;
      }
    }
    const data = record.data;
    const dataMessage =
      data && typeof data === 'object'
        ? (data as Record<string, unknown>).message
        : undefined;
    if (typeof dataMessage === 'string' && dataMessage.trim()) {
      message = dataMessage;
    } else if (
      message === undefined &&
      typeof record.message === 'string' &&
      record.message.trim() &&
      !(record instanceof Error)
    ) {
      message = record.message;
    }
  }
  if (message === undefined && error instanceof Error) {
    message = error.message;
  }
  const parts = [
    statusCode === undefined ? undefined : `HTTP ${statusCode}`,
    message?.replace(/\s+/gu, ' ').trim() || undefined,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return undefined;
  const text = redactSecrets(parts.join(': '));
  return text.length <= FAST_AGENT_INFERENCE_DETAIL_MAX_CHARS
    ? text
    : `${text.slice(0, FAST_AGENT_INFERENCE_DETAIL_MAX_CHARS - 1)}…`;
}

function resolveFastAgentInferenceMaxRetries(
  failure: FastAgentInferenceFailure,
): number {
  return failure.reason === 'rate_limited'
    ? FAST_AGENT_INFERENCE_MAX_RETRIES
    : FAST_AGENT_TRANSIENT_INFERENCE_MAX_RETRIES;
}

function resolveFastAgentInferenceRetryDelayMs(
  error: unknown,
  failure: FastAgentInferenceFailure,
  retryNumber: number,
): number {
  const rateLimited = failure.reason === 'rate_limited';
  const delayMs = resolveInferenceProviderRetryDelayMs({
    error,
    attemptNumber: retryNumber,
    rateLimited,
    ...(rateLimited
      ? {}
      : { maxDelayMs: FAST_AGENT_RETRYABLE_INFERENCE_MAX_DELAY_MS }),
  });

  if (rateLimited) {
    return delayMs;
  }

  return Math.round(
    delayMs * (1 + Math.random() * FAST_AGENT_TRANSIENT_RETRY_JITTER_RATIO),
  );
}

function formatFastAgentAutoPausedNotice(tool: {
  integrationName: string;
  toolName: string;
}): string {
  const toolLabel = tool.toolName.replace(/[_-]+/g, ' ').trim();
  return `Automatic approvals aren't available right now, so I paused Auto for this session and stopped before running ${toolLabel} from ${tool.integrationName}. Reply when you're ready to continue, and I'll ask you before running tools.`;
}

function formatFastAgentInferenceRetryNotice(
  notice: FastAgentInferenceRetryNotice,
): string {
  if (notice.freshSession) {
    return 'The inference provider rejected the request. Retrying once from a fresh session…';
  }
  const headline =
    notice.failure.reason === 'rate_limited'
      ? 'The inference provider is rate limiting requests.'
      : notice.failure.reason === 'gateway_blocked'
        ? 'Having trouble reaching the inference provider.'
        : notice.failure.reason === 'timeout'
          ? 'The inference provider did not respond in time.'
          : 'The inference provider returned a temporary error.';

  if (notice.delayMs === undefined || notice.maxAttempts === undefined) {
    return `${headline} Retrying automatically…`;
  }

  const seconds = Math.max(1, Math.round(notice.delayMs / 1_000));
  return `${headline} Retrying in ${seconds}s (attempt ${notice.attemptNumber}/${notice.maxAttempts}).`;
}

function formatFastAgentInferenceFailure(
  failure: FastAgentInferenceFailure,
  retried: boolean,
  context: { detail?: string; model?: string; providerName?: string } = {},
): string {
  const summary = formatFastAgentInferenceFailureSummary(
    failure,
    retried,
    context.providerName,
  );
  if (failure.reason !== 'provider_error' || !context.detail) return summary;
  const source = context.model ? ` (${context.model})` : '';
  return `${summary}\n\nProvider error${source}: ${context.detail}`;
}

function formatFastAgentInferenceFailureSummary(
  failure: FastAgentInferenceFailure,
  retried: boolean,
  providerName: string | undefined,
): string {
  switch (failure.reason) {
    case 'content_filter':
      return 'The inference provider blocked this response with its content filter, so retrying will not help. Try rephrasing the request or asking in a new thread.';
    case 'rate_limited':
      return retried
        ? 'The inference provider is still rate limiting requests after retrying. Any delegated tasks can keep running; please try again when provider capacity is available.'
        : 'The inference provider is rate limiting requests. Any delegated tasks can keep running; please try again when provider capacity is available.';
    case 'timeout':
      return retried
        ? 'The inference provider did not respond after retrying. Any delegated tasks can keep running; please try again in a moment.'
        : 'The inference provider did not respond. Any delegated tasks can keep running; please try again in a moment.';
    case 'endpoint_unreachable':
      return retried
        ? 'Could not reach the inference provider after retrying. Please try again in a moment.'
        : 'Could not reach the inference provider. Please try again in a moment.';
    case 'gateway_blocked':
      return retried
        ? 'The request is still being blocked by the inference provider gateway after retrying. Please try again in a moment.'
        : 'The request was blocked by the inference provider gateway. Please try again in a moment.';
    case 'insufficient_credits':
      return formatInferenceCreditsExhaustedMessage(providerName);
    case 'invalid_credentials':
      return 'Could not authenticate with the configured inference provider. An administrator needs to reconnect or replace its credentials.';
    case 'model_unavailable':
      return 'The configured model is not available from the inference provider. An administrator needs to select an available model.';
    default:
      return 'Could not complete the request because the inference provider returned an error. Please try again in a moment.';
  }
}

async function resolveFastAgentInferenceProviderName(
  model: string | undefined,
): Promise<string | undefined> {
  if (!model) return undefined;
  const isConnected = async (check: () => Promise<boolean>) => {
    try {
      return await check();
    } catch {
      return false;
    }
  };
  const [chatgptConnected, xaiSubscriptionConnected] = await Promise.all([
    model.startsWith('openai/')
      ? isConnected(() => isChatGptSubscriptionConnected())
      : false,
    model.startsWith('xai/')
      ? isConnected(() => isXaiSubscriptionConnected())
      : false,
  ]);
  return resolveInferenceProviderDisplayName(model, {
    chatgptConnected,
    xaiSubscriptionConnected,
  });
}

function waitForFastAgentInferenceRetry(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('The inference retry was aborted.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, delayMs);

    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function runFastAgentInferenceWithRetries<T>(
  run: (retriesUsed: number) => Promise<T>,
  onRetry?: (notice: FastAgentInferenceRetryNotice) => Promise<void>,
  options: FastAgentInferenceRetryOptions = {},
): Promise<T> {
  let totalRetryCount = 0;
  let rejectionRetryUsed = false;
  for (let retryNumber = 0; ; retryNumber += 1) {
    try {
      options.signal?.throwIfAborted();
      return await run(totalRetryCount);
    } catch (error) {
      const parked = findFastAgentDurableRetryScheduledError(error);
      if (parked) throw parked;
      if (isNonTaskOpenCodeSessionNotFoundError(error)) {
        throw error;
      }

      const failure = classifyNonTaskInferenceError(error);
      if (
        options.canRetry?.(error, failure) !== false &&
        (await options.switchToFallback?.(error, failure, totalRetryCount))
      ) {
        totalRetryCount = 0;
        rejectionRetryUsed = false;
        retryNumber = -1;
        await options.prepareRetry?.();
        continue;
      }
      if (
        failure.retryable &&
        totalRetryCount < FAST_AGENT_MAX_INFERENCE_RETRIES_PER_TURN &&
        options.consumeRetryBudgetReset?.() === true
      ) {
        retryNumber = 0;
      }
      const maxRetries = resolveFastAgentInferenceMaxRetries(failure);
      const rejectionRetry =
        !failure.retryable &&
        !rejectionRetryUsed &&
        options.retryRejection?.(error, failure) === true;
      if (
        (!failure.retryable && !rejectionRetry) ||
        options.canRetry?.(error, failure) === false ||
        retryNumber >= maxRetries ||
        totalRetryCount >= FAST_AGENT_MAX_INFERENCE_RETRIES_PER_TURN
      ) {
        throw new FastAgentInferenceError(failure, error);
      }
      if (rejectionRetry) rejectionRetryUsed = true;

      totalRetryCount += 1;
      const attemptNumber = retryNumber + 1;
      const delayMs = resolveFastAgentInferenceRetryDelayMs(
        error,
        failure,
        attemptNumber,
      );
      try {
        await onRetry?.({
          failure,
          attemptNumber,
          maxAttempts: maxRetries,
          delayMs,
          ...(rejectionRetry ? { freshSession: true } : {}),
        });
      } catch (noticeError) {
        console.warn(
          `[Fast Agent] Failed to post inference retry notice: ${formatErrorForLog(noticeError)}`,
        );
      }
      const parkedUntil = await options.deferRetry?.({
        failure,
        attemptNumber,
        maxAttempts: maxRetries,
        delayMs,
        inProcessAttempt: attemptNumber,
        ...(rejectionRetry ? { freshSession: true } : {}),
      });
      if (parkedUntil) {
        throw new FastAgentDurableRetryScheduledError(parkedUntil);
      }
      await options.prepareRetry?.();
      await waitForFastAgentInferenceRetry(delayMs, options.signal);
    }
  }

  throw new Error('Fast mode exhausted its inference retry loop.');
}

function buildUserTextMessage(text: string): ModelMessage {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function buildAssistantTextMessage(text: string): ModelMessage {
  return { role: 'assistant', content: [{ type: 'text', text }] };
}

function getFastAgentImageFiles(images: string[]): NonTaskPromptFile[] {
  return images.flatMap((image) => {
    const url = image.trim();
    const mime = /^data:(image\/[^;,]+);base64,/i.exec(url)?.[1];
    return mime ? [{ mime, url }] : [];
  });
}

function extractModelMessageText(message: ModelMessage): string[] {
  if (message.role !== 'user' && message.role !== 'assistant') {
    return [];
  }
  if (typeof message.content === 'string') {
    return [message.content];
  }
  return message.content.flatMap((part) =>
    part.type === 'text' ? [part.text] : [],
  );
}

function buildSupplementalThreadContext({
  threadContext,
  compatibilityMessages,
  currentMessageTs,
  surface,
}: {
  threadContext: FastAgentThreadMessage[];
  compatibilityMessages: ModelMessage[];
  currentMessageTs?: string;
  surface: FastAgentConversation['surface'];
}): string | undefined {
  const persistedMessageCounts = new Map<string, number>();
  for (const message of compatibilityMessages) {
    for (const text of extractModelMessageText(message)) {
      const normalizedText = normalizeThreadText(text);
      if (!normalizedText) continue;
      const key = `${message.role}:${normalizedText}`;
      persistedMessageCounts.set(
        key,
        (persistedMessageCounts.get(key) ?? 0) + 1,
      );
    }
  }

  const supplementalMessages = threadContext.filter((message) => {
    const normalizedText = normalizeThreadText(message.text);
    if (!normalizedText || message.ts === currentMessageTs) {
      return false;
    }
    const key = `${message.bot_id ? 'assistant' : 'user'}:${normalizedText}`;
    const remaining = persistedMessageCounts.get(key) ?? 0;
    if (remaining > 0) {
      persistedMessageCounts.set(key, remaining - 1);
      return false;
    }
    return true;
  });

  const text =
    surface === 'slack'
      ? wrapSlackThreadContext(
          supplementalMessages.map((message) => ({
            displayName: message.username?.trim() || message.user,
            text: message.text,
            ts: message.ts,
          })),
        )
      : wrapFastAgentThreadContext(supplementalMessages);

  return text;
}

function wrapFastAgentMessage(
  text: string,
  sender?: { displayName?: string; githubLogin?: string },
  agentContext?: string,
): string {
  const normalizedAgentContext = agentContext?.trim();
  const contextBlock = normalizedAgentContext
    ? `<current_message_context>\n${escapeFastAgentEnvelopeText(normalizedAgentContext)}\n</current_message_context>\n\n`
    : '';
  return `${contextBlock}<current_message>\n${escapeFastAgentEnvelopeJson({
    ...(sender?.displayName ? { sender_name: sender.displayName } : {}),
    ...(sender?.githubLogin ? { sender_github: sender.githubLogin } : {}),
    text,
  })}\n</current_message>`;
}

function escapeFastAgentEnvelopeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeFastAgentEnvelopeJson(value: Record<string, string>): string {
  return JSON.stringify(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const UNRESOLVED_REQUEST_TEXT_MAX_CHARS = 2_000;
const FAST_AGENT_RESUMED_TURN_REASON =
  'A service restart interrupted the previous attempt at this request before it finished.';
const FAST_AGENT_RESUMED_RETRY_TURN_REASON =
  'The previous attempt at this request failed with a temporary inference provider error and is being retried automatically.';
const PREVIOUS_ATTEMPT_MAX_CHARS = 12_000;
const PREVIOUS_ATTEMPT_REPLY_MAX_CHARS = 600;
const PREVIOUS_ATTEMPT_ARGUMENTS_MAX_CHARS = 800;
const LOST_TOOL_RESULT_TEXT =
  'Tool result lost due to restart. The call may or may not have taken effect; check before repeating it.';

type FastAgentRecordedCloseout =
  | {
      kind: 'delivered';
      purpose: 'closeout' | 'clarification';
      text: string;
    }
  | { kind: 'lost'; purpose: 'closeout' | 'clarification'; text: string };

function findRecordedCloseout(
  events: FastAgentTurnAttemptSummary['events'],
): FastAgentRecordedCloseout | null {
  const last = events.at(-1);
  if (!last) return null;
  if (last.kind === 'reply') {
    return last.purpose === 'closeout' || last.purpose === 'clarification'
      ? { kind: 'delivered', purpose: last.purpose, text: last.text }
      : null;
  }
  if (
    last.tool !== FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReply ||
    !last.arguments ||
    typeof last.arguments !== 'object'
  ) {
    return null;
  }
  const { purpose, message } = last.arguments as {
    purpose?: unknown;
    message?: unknown;
  };
  if (purpose !== 'closeout' && purpose !== 'clarification') return null;
  const text = typeof message === 'string' ? message.trim() : '';
  if (last.status === 'completed') {
    const lastReply = [...events]
      .reverse()
      .find(
        (event): event is FastAgentTurnAttemptReply => event.kind === 'reply',
      );
    return {
      kind: 'delivered',
      purpose,
      text: text || lastReply?.text || '',
    };
  }
  if (last.status !== 'unknown') return null;
  return text ? { kind: 'lost', purpose, text } : null;
}

function hasRecordedSuccessfulTaskLaunch(
  events: FastAgentTurnAttemptSummary['events'],
): boolean {
  return events.some((event) => {
    if (
      event.kind !== 'action' ||
      event.tool !== FAST_AGENT_NATIVE_TOOL_NAMES.launchTask ||
      event.status !== 'completed' ||
      !event.result
    ) {
      return false;
    }
    try {
      const result: unknown = JSON.parse(event.result);
      return (
        typeof result === 'object' &&
        result !== null &&
        'success' in result &&
        result.success === true
      );
    } catch {
      return false;
    }
  });
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function renderPreviousAttemptTranscript(
  attempt: FastAgentTurnAttemptSummary,
  { includeResults }: { includeResults: boolean },
): string {
  const blocks: string[] = [];
  for (const event of attempt.events) {
    if (event.kind === 'reply') {
      blocks.push(
        `[ASSISTANT]\n${escapeFastAgentEnvelopeText(clipText(event.text, PREVIOUS_ATTEMPT_REPLY_MAX_CHARS))}`,
      );
      continue;
    }
    const args = clipText(
      JSON.stringify(event.arguments ?? null),
      PREVIOUS_ATTEMPT_ARGUMENTS_MAX_CHARS,
    );
    blocks.push(
      `[TOOL_CALL ${escapeFastAgentEnvelopeText(event.tool)}]\n${escapeFastAgentEnvelopeText(args)}`,
    );
    if (event.status === 'unknown') {
      blocks.push(`[TOOL_RESULT lost]\n${LOST_TOOL_RESULT_TEXT}`);
    } else {
      const result = includeResults
        ? (event.result ?? '(no output recorded)')
        : '(output omitted)';
      blocks.push(
        `[TOOL_RESULT ${event.status}]\n${escapeFastAgentEnvelopeText(result)}`,
      );
    }
  }
  return blocks.join('\n\n');
}

function wrapFastAgentResumedTurn(
  reason: string,
  previousAttempt?: FastAgentTurnAttemptSummary | null,
): string {
  if (!previousAttempt || previousAttempt.events.length === 0) {
    return `<resumed_turn>${reason}</resumed_turn>`;
  }
  let transcript = renderPreviousAttemptTranscript(previousAttempt, {
    includeResults: true,
  });
  if (transcript.length > PREVIOUS_ATTEMPT_MAX_CHARS) {
    transcript = renderPreviousAttemptTranscript(previousAttempt, {
      includeResults: false,
    });
  }
  if (transcript.length > PREVIOUS_ATTEMPT_MAX_CHARS) {
    transcript = `${transcript.slice(0, PREVIOUS_ATTEMPT_MAX_CHARS)}… [previous attempt truncated]`;
  }
  return [
    `<resumed_turn>${reason}`,
    'Your previous attempt at this request produced the transcript below, ending where it was cut off. It is already part of this conversation: the replies were delivered to the user and the completed tool calls ran. Continue from the last entry as if you had just received it. Do not send those replies again or repeat calls that completed. A call whose result is marked failed returned an error; read that error before deciding whether to retry, because a timeout or a lost response can mean the call actually took effect.',
    `<previous_attempt_transcript>\n${transcript}\n</previous_attempt_transcript>`,
    '</resumed_turn>',
  ].join('\n');
}

function wrapFastAgentUnresolvedRequest(
  request: FastAgentUnresolvedRequest,
): string {
  const text =
    request.text.length > UNRESOLVED_REQUEST_TEXT_MAX_CHARS
      ? `${request.text.slice(0, UNRESOLVED_REQUEST_TEXT_MAX_CHARS)}…`
      : request.text;
  return `<unresolved_request>\n${escapeFastAgentEnvelopeJson({
    reason: request.reason,
    text,
  })}\n</unresolved_request>`;
}

function wrapFastAgentThreadContext(
  threadContext: FastAgentThreadMessage[],
): string | undefined {
  const messages = threadContext.flatMap((message) => {
    const text = normalizeThreadText(message.text);
    if (!text) return [];
    return [
      escapeFastAgentEnvelopeJson({
        sender_name: message.username?.trim() || message.user,
        message_id: message.ts,
        text,
      }),
    ];
  });

  return messages.length > 0
    ? `<thread_context>\n${messages.join('\n')}\n</thread_context>`
    : undefined;
}

function buildFastAgentMessages({
  question,
  currentMessageAgentContext,
  threadContext,
  compatibilityMessages,
  currentMessageTs,
  currentMessageSender,
  surface,
  reactionInput,
  turnSource,
  slackRoomoteUserId,
  unresolvedRequest,
  resumedAfterInterruption = false,
  resumedAfterInferenceRetry = false,
  previousAttempt,
  voiceMode = false,
}: {
  question: string;
  currentMessageAgentContext?: string;
  threadContext: FastAgentThreadMessage[];
  compatibilityMessages: ModelMessage[];
  currentMessageTs?: string;
  currentMessageSender?: {
    slackUserId?: string;
    displayName?: string;
    githubLogin?: string;
  };
  surface: FastAgentConversation['surface'];
  reactionInput: boolean;
  turnSource: FastAgentTurnSource;
  slackRoomoteUserId?: string;
  unresolvedRequest?: FastAgentUnresolvedRequest | null;
  resumedAfterInterruption?: boolean;
  resumedAfterInferenceRetry?: boolean;
  previousAttempt?: FastAgentTurnAttemptSummary | null;
  voiceMode?: boolean;
}): {
  bootstrapMessages: ModelMessage[];
  turnMessages: ModelMessage[];
  bootstrapThreadContextPresent: boolean;
  turnThreadContextPresent: boolean;
} {
  const normalizedQuestion = normalizeThreadText(question);
  const explicitSkillInvocationContext =
    turnSource === 'human' && !reactionInput
      ? buildFastAgentExplicitSkillInvocationContext(
          question,
          surface,
          slackRoomoteUserId,
        )
      : undefined;
  const contextualMessageTs = reactionInput ? undefined : currentMessageTs;
  const wrappedCurrentUserMessageText = reactionInput
    ? normalizedQuestion
    : surface === 'slack'
      ? currentMessageTs
        ? wrapSlackMessage(normalizedQuestion, {
            ts: currentMessageTs,
            senderSlackId: currentMessageSender?.slackUserId,
            senderName: currentMessageSender?.displayName,
            senderGithub: currentMessageSender?.githubLogin,
            agentContext: currentMessageAgentContext,
          })
        : normalizedQuestion
      : turnSource === 'human'
        ? wrapFastAgentMessage(
            normalizedQuestion,
            currentMessageSender,
            currentMessageAgentContext,
          )
        : normalizedQuestion;
  const currentUserMessageText = [
    voiceMode ? '<voice_mode active="true" />' : undefined,
    explicitSkillInvocationContext,
    wrappedCurrentUserMessageText,
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join('\n\n');
  const turnMessage = buildUserTextMessage(currentUserMessageText);
  const unresolvedRequestText = unresolvedRequest
    ? wrapFastAgentUnresolvedRequest(unresolvedRequest)
    : undefined;
  const resumedTurnText = resumedAfterInterruption
    ? wrapFastAgentResumedTurn(FAST_AGENT_RESUMED_TURN_REASON, previousAttempt)
    : resumedAfterInferenceRetry
      ? wrapFastAgentResumedTurn(
          FAST_AGENT_RESUMED_RETRY_TURN_REASON,
          previousAttempt,
        )
      : undefined;

  if (compatibilityMessages.length > 0) {
    const supplementalThreadContext = buildSupplementalThreadContext({
      threadContext,
      compatibilityMessages,
      currentMessageTs: contextualMessageTs,
      surface,
    });
    const turnMessages = [
      ...(supplementalThreadContext
        ? [buildUserTextMessage(supplementalThreadContext)]
        : []),
      ...(unresolvedRequestText
        ? [buildUserTextMessage(unresolvedRequestText)]
        : []),
      ...(resumedTurnText ? [buildUserTextMessage(resumedTurnText)] : []),
      turnMessage,
    ];
    return {
      bootstrapMessages: [...compatibilityMessages, ...turnMessages],
      turnMessages,
      bootstrapThreadContextPresent: Boolean(supplementalThreadContext),
      turnThreadContextPresent: Boolean(supplementalThreadContext),
    };
  }

  const { threadContext: serializedThreadContext, replyingTo } =
    contextualMessageTs && surface === 'slack'
      ? buildSlackThreadPromptBlocks({
          threadMessages: threadContext,
          currentMessageTs: contextualMessageTs,
        })
      : {
          threadContext: wrapFastAgentThreadContext(threadContext),
          replyingTo: undefined,
        };
  const bootstrapText = [
    serializedThreadContext,
    replyingTo,
    unresolvedRequestText,
    resumedTurnText,
    currentUserMessageText,
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join('\n\n');
  return {
    bootstrapMessages: [buildUserTextMessage(bootstrapText)],
    turnMessages: [
      ...(unresolvedRequestText
        ? [buildUserTextMessage(unresolvedRequestText)]
        : []),
      ...(resumedTurnText ? [buildUserTextMessage(resumedTurnText)] : []),
      turnMessage,
    ],
    bootstrapThreadContextPresent: Boolean(serializedThreadContext),
    turnThreadContextPresent: false,
  };
}

function serializeFastAgentMessages(messages: ModelMessage[]): string {
  return messages
    .map((message) => {
      const content = Array.isArray(message.content)
        ? message.content
            .map((part) =>
              part.type === 'text'
                ? part.text
                : `[${part.type} attachment omitted]`,
            )
            .join('\n')
        : String(message.content);
      return `[${message.role.toUpperCase()}]\n${content}`;
    })
    .join('\n\n');
}

function selectActiveTaskId(
  requestedTaskId: string | null | undefined,
  activeTasks: Map<string, FastAgentActiveTask>,
): { taskId?: string; error?: string } {
  if (activeTasks.size === 0) {
    return { error: 'There is no active or resumable delegated task.' };
  }
  const taskId =
    requestedTaskId ??
    (activeTasks.size === 1 ? activeTasks.keys().next().value : undefined);
  if (!taskId) {
    return {
      error:
        'Multiple delegated tasks are available. Ask the user which task they mean.',
    };
  }
  if (!activeTasks.has(taskId)) {
    return {
      error: `Task ${taskId} is not active or resumable in this conversation.`,
    };
  }
  return { taskId };
}

function toolFailure(error: unknown): { success: false; error: string } {
  if (error instanceof McpToolCallError && error.upstreamText) {
    return { success: false, error: error.upstreamText };
  }
  return { success: false, error: formatErrorForLog(error) };
}

function isSuccessfulChatReactionResult(
  result: unknown,
): result is { channelId: string; messageTs: string; name: string } {
  if (!result || typeof result !== 'object') return false;
  const value = result as Record<string, unknown>;
  return (
    typeof value.channelId === 'string' &&
    typeof value.messageTs === 'string' &&
    typeof value.name === 'string'
  );
}

const addRemoteMcpArgsSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    url: z
      .string()
      .regex(/^https:\/\/.*/)
      .url()
      .max(2_048),
    visibility: customMcpServerVisibilitySchema.optional(),
  })
  .strict();

const nativeIntegrationIdSchema = z.enum(
  MCP_INTEGRATIONS.map(({ id }) => id) as [string, ...string[]],
);
const connectIntegrationArgsSchema = z
  .object({ integrationId: nativeIntegrationIdSchema })
  .strict();

function resolveRAnalysisPreflight(input: {
  attachmentTexts: string[];
  availableEnvironments: RoutableEnvironment[];
}): {
  rAnalysisPreflight?: {
    filename: string;
    packages: string[];
    unresolvedPackageExpressions: string[];
    compatibleEnvironmentId?: string;
  };
} {
  const attachment = input.attachmentTexts
    .map(parseRAttachmentText)
    .find((value) => value !== null);
  if (!attachment) return {};

  const preflight = inspectRAnalysisScript(attachment.source);
  const compatible = input.availableEnvironments.find((environment) =>
    isCompatibleRecipeEnvironment(
      {
        isVerified: environment.isVerified ?? false,
        config: environment.config,
      },
      { packages: preflight.packages },
    ),
  );

  return {
    rAnalysisPreflight: {
      filename: attachment.filename,
      ...preflight,
      ...(compatible ? { compatibleEnvironmentId: compatible.id } : {}),
    },
  };
}

export async function answerFastAgentQuestion({
  question,
  images = [],
  attachmentTexts = [],
  currentMessageAgentContext,
  threadContext = [],
  userId,
  apiBaseUrl,
  conversation,
  canonicalConversation,
  currentMessageId,
  senderDisplayName,
  senderExternalId,
  activeTasks = [],
  adapter,
  signal,
  turnLockSignal = signal,
  model,
  reasoningEffort,
  turnSource = 'human',
  input,
  platformEventHandling = 'default',
  platformEventVisibility = 'optional',
  platformEventKind = 'delegated_task',
  automationLaunchCriteriaRequired = false,
  automationLaunchRootRequired = false,
  platformEventTimestampMs,
  automationReport = false,
  taskCommunicationTriage,
  taskCommunicationTriageEnabled = false,
  serviceCredentialPlatformActorUserId,
  serviceCredentialPlatformDenialReason,
  defaultImageArtifactIds = [],
  defaultCharts = [],
  allowSilentAmbientReply = false,
  directedAtRoomote,
  peerDirectedTurn = false,
  delegatedTaskInitiator,
  delegatedTaskVisibleInTranscript,
  platformEventTranscriptPayload,
  slackRoomoteUserId,
  currentDurableHumanFollowUpEventId,
  setupSnapshot,
  setupSession = false,
  voiceMode = false,
  durableAdmission,
  resumedAfterInterruption = false,
  resumedAfterInferenceRetry = false,
}: {
  question: string;
  images?: string[];
  attachmentTexts?: string[];
  currentMessageAgentContext?: string;
  threadContext?: FastAgentThreadMessage[];
  userId: string;
  apiBaseUrl?: string;
  conversation: FastAgentConversation;
  canonicalConversation?: FastAgentConversation;
  currentMessageId?: string;
  senderDisplayName?: string;
  senderExternalId?: string;
  activeTasks?: FastAgentActiveTask[];
  adapter: FastAgentTurnAdapter;
  signal?: AbortSignal;
  turnLockSignal?: AbortSignal;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  turnSource?: FastAgentTurnSource;
  input?: FastAgentHumanInput;
  platformEventHandling?: FastAgentPlatformEventHandling;
  platformEventVisibility?: FastAgentPlatformEventVisibility;
  platformEventKind?: FastAgentPlatformEventKind;
  automationLaunchCriteriaRequired?: boolean;
  automationLaunchRootRequired?: boolean;
  platformEventTimestampMs?: number;
  automationReport?: boolean;
  taskCommunicationTriage?: TaskCommunicationTriageHint;
  taskCommunicationTriageEnabled?: boolean;
  serviceCredentialPlatformActorUserId?: string;
  serviceCredentialPlatformDenialReason?:
    | 'no_acting_user'
    | 'actor_owner_mismatch';
  defaultImageArtifactIds?: string[];
  defaultCharts?: DataVisualizationInput[];
  allowSilentAmbientReply?: boolean;
  directedAtRoomote?: boolean;
  peerDirectedTurn?: boolean;
  delegatedTaskInitiator?: FastAgentHumanFollowUpEvent['delegatedTaskInitiator'];
  delegatedTaskVisibleInTranscript?: boolean;
  platformEventTranscriptPayload?: Record<string, unknown>;
  slackRoomoteUserId?: string;
  currentDurableHumanFollowUpEventId?: string;
  setupSnapshot?: string;
  setupSession?: boolean;
  voiceMode?: boolean;
  durableAdmission?: {
    eventId: string;
    inferenceRetries?: number;
  };
  resumedAfterInterruption?: boolean;
  resumedAfterInferenceRetry?: boolean;
}): Promise<string> {
  const chatInitiationOrder = createChatInitiationOrder();
  const turnId = buildFastAgentTurnId({
    currentMessageId,
  });
  const diagnostics = new FastAgentTurnDiagnostics({
    conversation,
    currentMessageId,
    hasImages: images.length > 0,
    modelRole: FAST_AGENT_MODEL_ROLE,
    turnSource,
    userId,
  });
  const platformEvent = turnSource === 'platform_event';
  const requiredSetupEvent =
    platformEvent &&
    platformEventVisibility === 'required' &&
    (platformEventKind === 'setup' ||
      (setupSession && platformEventKind === 'input_response'));
  const automationReply =
    platformEvent && (platformEventKind === 'automation' || automationReport);
  const automationLaunchCriteriaExperimentEnabled =
    await isDeploymentExperimentEnabled('automationLaunchCriteria').catch(
      (error: unknown) => {
        console.warn(
          `[Fast Agent] Could not read custom automation launch-criteria experiment: ${formatErrorForLog(error)}`,
        );
        return false;
      },
    );
  const automationLaunchGateRequired =
    platformEvent &&
    platformEventKind === 'automation' &&
    automationLaunchCriteriaExperimentEnabled &&
    automationLaunchCriteriaRequired;
  let automationLaunchGateState: 'pending' | 'continued' | 'stopped' =
    automationLaunchGateRequired ? 'pending' : 'continued';
  let automationLaunchGateStopped = false;
  const automationLaunchToolResults: FastAgentAutomationToolResult[] = [];
  let automationLaunchToolResultBytes = 0;
  const resolvedDirectedAtRoomote =
    directedAtRoomote ?? (!platformEvent && !allowSilentAmbientReply);
  const humanInput = input ?? ({ type: 'message' } as const);
  const reactionInput =
    !platformEvent && humanInput.type === FAST_AGENT_REACTION_INPUT_TYPE;
  const addressedToRoomote =
    !platformEvent &&
    humanInput.type !== FAST_AGENT_REACTION_INPUT_TYPE &&
    allowSilentAmbientReply &&
    directedAtRoomote === true;
  const resolvedPeerDirectedTurn =
    !addressedToRoomote &&
    peerDirectedTurn &&
    allowSilentAmbientReply &&
    !platformEvent &&
    !reactionInput;
  const substantiveHumanInput = !platformEvent && !reactionInput;
  const currentMessageReactable = substantiveHumanInput;
  const transcriptPayload = reactionInput
    ? { externalInput: humanInput.externalInput }
    : platformEventTranscriptPayload;
  const turnVisibleMessages: ModelMessage[] = [];
  let mirroredMessageCount = 0;
  let canonicalConversationId: string | null = null;
  let currentSessionPrivacy: 'shared' | 'private' = 'shared';
  let currentPrivateOwnerUserId: string | null = null;
  let privateSessionsExperimentEnabled = false;
  let availableIntegrations: FastAgentIntegration[] = [];
  let codeModeIntegrationsActiveForTurn = false;
  let codeModeMcpCapabilityForTurn: string | null = null;
  let codeModeDirectoryForTurn: string | null = null;
  let codeModeMountedIntegrationIdsForTurn = new Set<string>();
  let codeModeServerNamesForTurn = new Map<string, string>();
  let codeModeOpenCodeServerUrl: string | null = null;
  let durableOpenCodeSessionId: string | null = null;
  let lastVisibleMessage = '';
  let setupTurnFailed = false;
  let agentSavedMemoryThisTurn = false;
  const steeredHumanRequests: string[] = [];
  let priorAssistantMessage: string | undefined;
  let modelAuthorizationDialogue: ModelRequestMessage[] = [];
  let modelAuthorizationModels: readonly TaskModelOption[] = [];
  let lastResolvedInferenceModel: string | undefined;
  let restoreSessionModel: (
    error: FastAgentInferenceError,
  ) => Promise<void> = async () => undefined;
  let currentInferenceRetryState: () => FastAgentInferenceRetryState | null =
    () => null;
  let leftModelOnTemporaryFailure = false;
  let triedOrchestrationModels: () => string[] = () => [];
  let currentInstructionVersion = 0;
  const assistantInstructionVersions = new Map<string, number>();
  const closedInstructionVersions = new Set<number>();
  let steeredDirectedFollowUp = false;
  const silentCompletionAllowed = () =>
    !(platformEvent && platformEventVisibility === 'required') &&
    (Boolean(reactionInput) ||
      Boolean(platformEvent) ||
      allowSilentAmbientReply) &&
    !steeredDirectedFollowUp;
  const getInstructionVersion = (messageId?: string) =>
    (messageId ? assistantInstructionVersions.get(messageId) : undefined) ??
    currentInstructionVersion;
  const isInstructionClosed = (
    instructionVersion = currentInstructionVersion,
  ) => closedInstructionVersions.has(instructionVersion);
  let inferenceRetryReply: FastAgentReplyHandle | undefined;
  let inferenceRetryNoticeVisible = false;
  let inferenceRetryMessageIndex: number | undefined;
  let inferenceRetryCanonicalEvent:
    | { eventId: string; turnSeq: number }
    | undefined;
  let inferenceRetryAttempted = false;
  let inferenceRecoveryEpisodeStartedAt: number | undefined;
  const reportedInferenceNotices = new Set<string>();
  const noteInferenceRecoveryProgress = () => {
    inferenceRecoveryEpisodeStartedAt = undefined;
    reportedInferenceNotices.clear();
  };
  let turnProgressMarker = 0;
  let consumedProgressMarker = 0;
  let activeOpenCodeSessionId: string | null = null;
  let completedOpenCodeMessage: NonTaskOpenCodeCompletedMessage | null = null;
  let completedOpenCodeInstructionVersion: number | null = null;
  let nextAssistantOrdinal = 0;
  let nextToolOrdinal = 0;
  let nextRetryNoticeOrdinal = 0;
  let nextTurnSeq = 0;
  const degradedContextComponents = new Set<string>();
  let nativeSteer: NonTaskOpenCodeNativeSteer | undefined;
  let activeToolExecutions = 0;
  let respondingLeaseRenewalTimer: ReturnType<typeof setInterval> | undefined;
  let respondingLeaseRenewal: Promise<void> = Promise.resolve();
  let durableTurnReplayable = Boolean(durableAdmission);
  const revokeDurableTurnReplay = async (reason: string): Promise<boolean> => {
    if (!durableAdmission || !durableTurnReplayable) return true;
    try {
      const revoked = await revokeFastAgentDurableTurnReplay(
        durableAdmission.eventId,
        reason,
      );
      if (!revoked) {
        console.warn(
          `[Fast Agent] Durable turn row ${durableAdmission.eventId} was no longer pending when replay revocation was attempted; refusing the action.`,
        );
        return false;
      }
      durableTurnReplayable = false;
      return true;
    } catch (error) {
      console.warn(
        `[Fast Agent] Failed to revoke durable turn replay: ${formatErrorForLog(error)}`,
      );
      return false;
    }
  };
  const settleDurableTurn = async () => {
    if (!durableAdmission) return;
    durableTurnReplayable = false;
    await markFastAgentDurableTurnDelivered(durableAdmission.eventId).catch(
      (error) => {
        console.warn(
          `[Fast Agent] Failed to settle durable turn: ${formatErrorForLog(error)}`,
        );
      },
    );
  };
  let durableTurnDeferred = false;
  let durableRetriesConsumed = durableAdmission?.inferenceRetries ?? 0;
  const canParkDurableRetry = () =>
    Boolean(
      durableAdmission &&
      durableTurnReplayable &&
      adapter.requestDurableRetry &&
      !Env.R_FAST_DURABLE_RETRY_DISABLED &&
      !signal?.aborted &&
      !isInstructionClosed() &&
      durableRetriesConsumed < FAST_AGENT_DURABLE_RETRY_MAX_PARKS,
    );
  const deferInferenceRetry = async (
    notice: FastAgentInferenceRetryNotice & { inProcessAttempt: number },
  ): Promise<Date | null> => {
    if (
      !durableAdmission ||
      !adapter.requestDurableRetry ||
      !canParkDurableRetry() ||
      notice.delayMs === undefined
    ) {
      return null;
    }
    if (
      !notice.freshSession &&
      notice.inProcessAttempt < 2 &&
      notice.delayMs < FAST_AGENT_DURABLE_RETRY_IMMEDIATE_PARK_WAIT_MS
    ) {
      return null;
    }
    const now = Date.now();
    const episodeStartedAt = inferenceRecoveryEpisodeStartedAt ?? now;
    const parkDelayMs = Math.max(
      notice.delayMs,
      Math.min(
        FAST_AGENT_DURABLE_RETRY_PARK_MAX_DELAY_MS,
        FAST_AGENT_DURABLE_RETRY_PARK_BASE_DELAY_MS *
          2 ** durableRetriesConsumed,
      ),
    );
    if (
      durableRetriesConsumed >= FAST_AGENT_DURABLE_RETRY_MAX_PARKS ||
      now + parkDelayMs - episodeStartedAt > FAST_AGENT_DURABLE_RETRY_HORIZON_MS
    ) {
      return null;
    }
    const retryAt = new Date(now + parkDelayMs);
    const inferenceRetries = durableRetriesConsumed + 1;
    const scheduled = await scheduleFastAgentDurableTurnRetry(
      durableAdmission.eventId,
      {
        retryAt,
        inferenceRetries,
        reason: `Inference retry ${inferenceRetries} scheduled (${notice.failure.reason}).`,
      },
    ).catch((error) => {
      console.warn(
        `[Fast Agent] Failed to schedule a durable inference retry: ${formatErrorForLog(error)}`,
      );
      return false;
    });
    if (!scheduled) return null;
    durableTurnReplayable = false;
    durableTurnDeferred = true;
    durableRetriesConsumed = inferenceRetries;
    if (notice.freshSession && canonicalConversationId) {
      try {
        await setFastAgentOpenCodeSession({
          sessionId: canonicalConversationId,
          openCodeSessionId: null,
        });
        durableOpenCodeSessionId = null;
        fastAgentOpenCodeSessionManager.invalidate(canonicalConversationId);
      } catch (error) {
        console.warn(
          `[Fast Agent] Failed to forget the rejected OpenCode session for the parked retry: ${formatErrorForLog(error)}`,
        );
      }
    }
    await adapter.requestDurableRetry(retryAt).catch((error) => {
      console.warn(
        `[Fast Agent] Failed to queue the durable inference retry wakeup: ${formatErrorForLog(error)}`,
      );
    });
    console.info(
      `[Fast Agent] Parked the turn for a durable inference retry (row=${durableAdmission.eventId}, retryAt=${retryAt.toISOString()}, retries=${inferenceRetries}, reason=${notice.failure.reason}).`,
    );
    return retryAt;
  };
  let activeHumanSteerPoll = Promise.resolve();
  const injectedHumanFollowUpIds = new Set<string>();
  const deferredOversizedHumanFollowUpIds = new Set<string>();
  const humanFollowUpTurnSeqs = new Map<string, number>();
  const injectedHumanFollowUpMessages: ModelMessage[] = [];
  const injectedHumanFollowUpFiles: NonTaskPromptFile[] = [];
  const turnImages = new Map<string, NonTaskPromptFile>();
  let imageDeliveryPromise: Promise<FastAgentImageDelivery> | undefined;
  let resolvedImageDelivery: FastAgentImageDelivery | undefined;
  let imageHelperFallbackUsed = false;
  let pendingImageHelperFallback: Extract<
    NonTaskInputModalityDelivery,
    { delivery: 'helper' }
  > | null = null;
  const resolveImageDelivery = (): Promise<FastAgentImageDelivery> => {
    imageDeliveryPromise ??= resolveNonTaskInputModalityDelivery({
      modality: 'image',
      modelRole: FAST_AGENT_MODEL_ROLE,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    })
      .catch((error: unknown): FastAgentImageDelivery => {
        if (error instanceof NonTaskInputModalityUnsupportedError) {
          return { delivery: 'unsupported' };
        }
        console.warn(
          `[Fast Agent] Could not resolve image delivery for conversation ${canonicalConversationId ?? 'unknown'}; attaching images directly. ${formatErrorForLog(error)}`,
        );
        return { delivery: 'direct', model: 'unresolved' };
      })
      .then((resolved) => {
        resolvedImageDelivery = resolved;
        diagnostics.recordImageDelivery(resolved);
        return resolved;
      });
    return imageDeliveryPromise;
  };
  type HeldTurnImage = { id: string; file: NonTaskPromptFile };
  const commitTurnImages = (held: HeldTurnImage[]) => {
    for (const { id, file } of held) turnImages.set(id, file);
  };
  const holdImagesForPrompt = (
    files: NonTaskPromptFile[],
    text: string,
    delivery: FastAgentImageDelivery,
  ): { files: NonTaskPromptFile[]; text: string; held: HeldTurnImage[] } => {
    if (files.length === 0 || delivery.delivery === 'direct') {
      return { files, text, held: [] };
    }
    const held = files.map((file, index) => ({
      id: `image-${turnImages.size + index + 1}`,
      file,
    }));
    return {
      files: [],
      text: `${text}\n\n${buildFastAgentImageNotice(held, delivery)}`,
      held,
    };
  };
  const prepareImagesForPrompt = async (
    files: NonTaskPromptFile[],
    text: string,
  ): Promise<{ files: NonTaskPromptFile[]; text: string }> => {
    if (files.length === 0) return { files, text };
    const prepared = holdImagesForPrompt(
      files,
      text,
      await resolveImageDelivery(),
    );
    commitTurnImages(prepared.held);
    return prepared;
  };
  const withTurnImageNotice = (text: string): string => {
    if (turnImages.size === 0 || !resolvedImageDelivery) return text;
    return `${text}\n\n${buildFastAgentImageNotice(
      [...turnImages].map(([id, file]) => ({ id, file })),
      resolvedImageDelivery,
    )}`;
  };
  const inspectTurnImages = async (args: {
    question: string;
    imageIds?: string[] | null;
  }): Promise<unknown> => {
    if (turnImages.size === 0) {
      return {
        success: false,
        error:
          'No image attachments are held for this turn. Images the current model can view are delivered with the prompt itself.',
      };
    }
    const requestedIds = args.imageIds?.length
      ? args.imageIds
      : [...turnImages.keys()];
    const unknownIds = requestedIds.filter((id) => !turnImages.has(id));
    if (unknownIds.length > 0) {
      return {
        success: false,
        error: `Unknown image attachment ID(s): ${unknownIds.join(', ')}. Use the IDs listed in the turn's image notice.`,
      };
    }
    const delivery = await resolveImageDelivery();
    if (delivery.delivery !== 'helper') {
      return {
        success: false,
        error:
          'No configured model accepts image input, so the attachments cannot be inspected. Tell the user the image could not be viewed.',
      };
    }
    const entries = requestedIds.map((id) => ({
      id,
      file: turnImages.get(id)!,
    }));
    const observations = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentImageInspection,
      userId,
      fastConversationId: canonicalConversationId,
      model: delivery.helperModel,
      ...(delivery.helperReasoningEffort
        ? { reasoningEffort: delivery.helperReasoningEffort }
        : {}),
      system: FAST_AGENT_IMAGE_INSPECTION_SYSTEM_PROMPT,
      prompt: buildFastAgentImageInspectionPrompt(args.question, entries),
      files: entries.map(({ file }) => file),
      requiredInputModality: 'image',
      timeoutMs: FAST_AGENT_IMAGE_INSPECTION_TIMEOUT_MS,
    });
    return { success: true, imageIds: requestedIds, observations };
  };
  const completedChatReactionSignatures = new Set<string>();
  const completedChatReplySignatures = new Set<string>();
  const completedTaskActions = new Set<string>();
  const taskMessageGuard = new FastAgentTaskMessageGuard();
  const stopHumanSteerPolling = () => {
    nativeSteer = undefined;
  };
  signal?.addEventListener('abort', stopHumanSteerPolling, { once: true });

  const allocateCanonicalEvent = (slot: string) => ({
    eventId: `${turnId}:${slot}`,
    turnSeq: nextTurnSeq++,
  });
  const replyTextTracker = createFastAgentReplyTextTracker();
  const replyStream = createFastAgentReplyStreamPublisher({
    getConversationId: () => canonicalConversationId,
  });
  let surfaceDisposed = false;
  let surfaceActivityStarted = false;
  const startSurfaceActivity = () => {
    if (surfaceDisposed || surfaceActivityStarted || !adapter.activity) return;
    surfaceActivityStarted = true;
    try {
      adapter.activity.start();
    } catch (error) {
      console.warn(
        `[Fast Agent] Failed to start surface activity: ${formatErrorForLog(error)}`,
      );
    }
  };
  let streamedReply:
    | { eventId: string; turnSeq: number; sentText: string }
    | undefined;
  const surfaceReplyStream = createFastAgentSurfaceReplyStreamer({
    ...(adapter.createReplyStream && !platformEvent
      ? {
          createStream: adapter.createReplyStream,
          ...(adapter.replyStreamStartDelayMs !== undefined
            ? { startDelayMs: adapter.replyStreamStartDelayMs }
            : {}),
        }
      : {}),
  });
  const onAssistantTextUpdated = (update: NonTaskOpenCodeAssistantText) => {
    replyTextTracker.apply(update);
    if (isInstructionClosed(getInstructionVersion(update.messageId))) return;
    const text = replyTextTracker.unconsumedText();
    if (!text.trim()) return;
    startSurfaceActivity();
    surfaceReplyStream.update(text, replyTextTracker.hasIncompleteUnconsumed());
    streamedReply ??= {
      ...allocateCanonicalEvent(`assistant:${nextAssistantOrdinal++}`),
      sentText: '',
    };
    if (!text.startsWith(streamedReply.sentText)) return;
    const delta = text.slice(streamedReply.sentText.length);
    if (!delta) return;
    streamedReply.sentText = text;
    replyStream.publishChunk({
      eventId: streamedReply.eventId,
      sessionId: activeOpenCodeSessionId,
      turnId: update.messageId,
      fastTurnId: turnId,
      ts: Date.now(),
      text: delta,
    });
  };
  const takeStreamedReplyEvent = async () => {
    const streamed = streamedReply;
    streamedReply = undefined;
    if (!streamed) return undefined;
    await replyStream.flush();
    return { eventId: streamed.eventId, turnSeq: streamed.turnSeq };
  };
  const dropStreamedReply = () => {
    streamedReply = undefined;
  };
  const waitForSettledReplyText = async () => {
    const deadline = Date.now() + FAST_AGENT_REPLY_TEXT_SETTLE_TIMEOUT_MS;
    while (
      !signal?.aborted &&
      (!replyTextTracker.unconsumedText().trim() ||
        replyTextTracker.hasIncompleteUnconsumed()) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, FAST_AGENT_REPLY_TEXT_SETTLE_POLL_MS),
      );
    }
  };
  const resolveTerminalReplyText = (promptText: string) => {
    if (!replyTextTracker.sawText()) return promptText;
    const delivered = completedOpenCodeMessage?.id
      ? replyTextTracker.consumedText(completedOpenCodeMessage.id)
      : '';
    const remainder = !delivered
      ? promptText
      : promptText.startsWith(delivered)
        ? promptText.slice(delivered.length)
        : automationReply
          ? promptText
          : replyTextTracker.unconsumedText();
    replyTextTracker.consumeUnconsumed();
    return remainder;
  };
  const persistCanonicalMessage = async (
    message: Parameters<typeof upsertFastAgentMessage>[0]['message'],
    bestEffort = false,
  ): Promise<
    Awaited<ReturnType<typeof upsertFastAgentMessage>> | undefined
  > => {
    if (!canonicalConversationId) {
      if (bestEffort) return;
      throw new Error(
        'Fast conversation is not ready for message persistence.',
      );
    }

    try {
      return await upsertFastAgentMessage({
        sessionId: canonicalConversationId,
        message,
      });
    } catch (error) {
      if (!bestEffort) throw error;
      console.error(
        `[Fast Agent] Failed to persist canonical message conversation=${canonicalConversationId} event=${message.eventId}: ${formatErrorForLog(error)}`,
      );
    }
  };
  const drainPendingHumanSteers = async () => {
    if (
      signal?.aborted ||
      !canonicalConversationId ||
      !nativeSteer ||
      activeToolExecutions > 0
    ) {
      return;
    }

    for (;;) {
      const rows = await getPendingFastAgentHumanFollowUps(
        canonicalConversationId,
        currentDurableHumanFollowUpEventId,
      );
      if (
        signal?.aborted ||
        rows.length === 0 ||
        !nativeSteer ||
        activeToolExecutions > 0
      ) {
        return;
      }
      if (deferredOversizedHumanFollowUpIds.has(rows[0]!.id)) return;

      const alreadyInjectedIds: string[] = [];
      let batch: Array<{
        row: (typeof rows)[number];
        followUp: z.infer<typeof fastAgentHumanFollowUpEventSchema>;
        followUpTurnId: string;
        turnMessages: ModelMessage[];
        serializedPrompt: string;
        files: NonTaskPromptFile[];
      }> = [];
      let batchTextBytes = 0;
      let batchFileCount = 0;
      let batchFileBytes = 0;
      let requiresSeparateTurn = false;

      for (const row of rows) {
        const parsed = fastAgentHumanFollowUpEventSchema.safeParse(row.event);
        if (
          !parsed.success ||
          row.parent.sessionId !== canonicalConversationId
        ) {
          await db
            .update(fastAgentParentEvents)
            .set({
              discardedAt: new Date(),
              lastError: 'Queued Fast human follow-up was invalid.',
              updatedAt: new Date(),
            })
            .where(eq(fastAgentParentEvents.id, row.id));
          continue;
        }

        if (injectedHumanFollowUpIds.has(row.id)) {
          alreadyInjectedIds.push(row.id);
          continue;
        }

        const followUp = parsed.data;
        if (
          !isDeepStrictEqual(
            followUp.delegatedTaskInitiator,
            delegatedTaskInitiator,
          ) ||
          (followUp.delegatedTaskVisibleInTranscript ?? true) !==
            (delegatedTaskVisibleInTranscript ?? true)
        ) {
          requiresSeparateTurn = true;
          break;
        }
        if (followUp.userId !== userId) {
          requiresSeparateTurn = true;
          break;
        }
        if (followUp.peerDirectedTurn) {
          requiresSeparateTurn = true;
          break;
        }
        const followUpAddressed =
          followUp.directedAtRoomote === true &&
          followUp.allowSilentAmbientReply === true;
        if (followUpAddressed !== addressedToRoomote) {
          requiresSeparateTurn = true;
          break;
        }
        if (followUp.sourceControlReplyTarget) {
          requiresSeparateTurn = true;
          break;
        }

        const followUpTurnId = buildFastAgentTurnId({
          currentMessageId: followUp.currentMessageId,
        });
        const { turnMessages } = buildFastAgentMessages({
          question: followUp.question,
          threadContext: [],
          compatibilityMessages: [],
          currentMessageAgentContext: followUp.agentContext,
          currentMessageTs: followUp.currentMessageId,
          currentMessageSender: {
            slackUserId: followUp.senderExternalId,
            displayName: followUp.senderDisplayName,
          },
          surface: conversation.surface,
          reactionInput: false,
          turnSource: 'human',
          slackRoomoteUserId,
        });
        const serializedPrompt = serializeFastAgentMessages(turnMessages);
        const files = getFastAgentImageFiles(followUp.images ?? []);
        const serializedPromptBytes = Buffer.byteLength(
          serializedPrompt,
          'utf8',
        );
        const filesBytes = files.reduce(
          (total, file) =>
            total +
            Buffer.byteLength(file.url, 'utf8') +
            Buffer.byteLength(file.mime, 'utf8') +
            Buffer.byteLength(file.filename ?? '', 'utf8'),
          0,
        );
        const separatorBytes = batch.length > 0 ? 2 : 0;
        const exceedsBatchLimit =
          batch.length >= FAST_AGENT_HUMAN_STEER_MAX_MESSAGES ||
          batchTextBytes + separatorBytes + serializedPromptBytes >
            FAST_AGENT_HUMAN_STEER_MAX_TEXT_BYTES ||
          batchFileCount + files.length > FAST_AGENT_HUMAN_STEER_MAX_FILES ||
          batchFileBytes + filesBytes > FAST_AGENT_HUMAN_STEER_MAX_FILE_BYTES;
        if (exceedsBatchLimit) {
          if (batch.length > 0) break;
          deferredOversizedHumanFollowUpIds.add(row.id);
          console.info(
            `[Fast Agent] Native steer deferred. conversationId="${canonicalConversationId}" reason="oversized_singleton"`,
          );
          return;
        }

        batchTextBytes += separatorBytes + serializedPromptBytes;
        batchFileCount += files.length;
        batchFileBytes += filesBytes;
        batch.push({
          row,
          followUp,
          followUpTurnId,
          turnMessages,
          serializedPrompt,
          files,
        });
      }

      await markFastAgentHumanFollowUpsDelivered(alreadyInjectedIds);
      if (batch.length === 0) {
        if (requiresSeparateTurn) return;
        continue;
      }

      if (signal?.aborted) return;
      const claimedIds = await claimFastAgentHumanFollowUpSteers(
        batch.map(({ row }) => row.id),
      );
      batch = batch.filter(({ row }) => claimedIds.has(row.id));
      if (batch.length === 0) {
        if (requiresSeparateTurn) return;
        continue;
      }
      let steerDelivered = false;
      try {
        for (const { row, followUp, followUpTurnId } of batch) {
          await persistCanonicalMessage({
            eventId: `${followUpTurnId}:user`,
            turnId: followUpTurnId,
            turnSeq:
              humanFollowUpTurnSeqs.get(row.id) ??
              (() => {
                const turnSeq = nextTurnSeq++;
                humanFollowUpTurnSeqs.set(row.id, turnSeq);
                return turnSeq;
              })(),
            ts: row.createdAt.getTime(),
            eventType: ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
            role: 'user',
            contentBlocks: buildFastAgentUserContentBlocks(
              normalizeThreadText(followUp.question),
              followUp.images ?? [],
            ),
            metadata: {
              visibleInTranscript: true,
              turnSource: 'human',
              userId: followUp.userId,
              clientMessageId: followUp.currentMessageId,
              ...(followUp.senderDisplayName
                ? {
                    userName: followUp.senderDisplayName,
                    senderDisplayName: followUp.senderDisplayName,
                  }
                : {}),
              ...(followUp.senderExternalId
                ? { senderExternalId: followUp.senderExternalId }
                : {}),
            },
            payload: {},
            source: conversation.surface,
            nativeSessionId: activeOpenCodeSessionId,
          });
        }
        if (signal?.aborted || !nativeSteer || activeToolExecutions > 0) {
          return;
        }
        const batchMessages = batch.flatMap(({ turnMessages }) => turnMessages);
        const batchSourceFiles = batch.flatMap(({ files }) => files);
        const batchText = batch
          .map(({ serializedPrompt }) => serializedPrompt)
          .join('\n\n');
        const batchImageDelivery =
          batchSourceFiles.length > 0
            ? await resolveImageDelivery()
            : undefined;
        if (signal?.aborted || !nativeSteer || activeToolExecutions > 0) {
          return;
        }
        const batchInput = batchImageDelivery
          ? holdImagesForPrompt(batchSourceFiles, batchText, batchImageDelivery)
          : { files: batchSourceFiles, text: batchText, held: [] };
        const batchFiles = batchInput.files;
        const batchPrompt = batchInput.text;
        const firstRow = batch[0]!.row;
        const previousInstructionVersion = currentInstructionVersion;
        const steerInstructionVersion = previousInstructionVersion + 1;
        currentInstructionVersion = steerInstructionVersion;
        modelAuthorizationDialogue = [
          ...modelAuthorizationDialogue,
          ...batch.map(({ followUp }) => ({
            role: 'user' as const,
            text: followUp.question,
          })),
        ];
        try {
          await persistFastAgentModelAuthorizationSnapshot(
            canonicalConversationId!,
            turnId,
            snapshotModelRequestDialogue(
              modelAuthorizationDialogue,
              modelAuthorizationModels,
            ),
          );
          await nativeSteer({
            messageId: buildFastAgentNativeSteerMessageId(
              firstRow.id,
              firstRow.createdAt,
            ),
            text: batchPrompt,
            files: batchFiles,
          });
        } catch (error) {
          if (currentInstructionVersion === steerInstructionVersion) {
            currentInstructionVersion = previousInstructionVersion;
          }
          throw error;
        }
        commitTurnImages(batchInput.held);
        if (signal?.aborted) return;
        console.info(
          `[Fast Agent] Native steer accepted. conversationId="${canonicalConversationId}" followUpCount=${batch.length}`,
        );
        for (const { row, followUp } of batch) {
          injectedHumanFollowUpIds.add(row.id);
          steeredHumanRequests.push(followUp.question);
        }
        if (
          batch.some(
            ({ followUp }) => followUp.allowSilentAmbientReply !== true,
          )
        ) {
          steeredDirectedFollowUp = true;
          startSurfaceActivity();
        } else if (
          batch.some(({ followUp }) => followUp.directedAtRoomote === true)
        ) {
          startSurfaceActivity();
        }
        injectedHumanFollowUpMessages.push(...batchMessages);
        injectedHumanFollowUpFiles.push(...batchFiles);
        completedChatReactionSignatures.clear();
        completedChatReplySignatures.clear();
        completedTaskActions.clear();
        taskMessageGuard.clear();
        turnVisibleMessages.push(...batchMessages);
        await markFastAgentHumanFollowUpsDelivered(
          batch.map(({ row }) => row.id),
        );
        steerDelivered = true;
      } finally {
        if (!steerDelivered) {
          await releaseFastAgentHumanFollowUpSteerClaims([...claimedIds]).catch(
            (error: unknown) => {
              console.error(
                `[Fast Agent] Failed to release native steer claims; they expire on their own: ${formatErrorForLog(error)}`,
              );
            },
          );
        }
      }
    }
  };
  const schedulePendingHumanSteerDrain = () => {
    activeHumanSteerPoll = activeHumanSteerPoll
      .then(drainPendingHumanSteers)
      .catch((error) => {
        console.error(
          `[Fast Agent] Failed to inject a native human steer: ${formatErrorForLog(error)}`,
        );
      });
    return activeHumanSteerPoll;
  };
  const persistAssistantReply = async ({
    reply,
    event,
    platformMessageId,
    nativeMessage,
    inferenceRetryNotice = false,
    visibleInTranscript = true,
    interruptionReason,
    ts,
  }: {
    reply: FastAgentReply;
    event: { eventId: string; turnSeq: number };
    platformMessageId?: string;
    nativeMessage?: NonTaskOpenCodeCompletedMessage | null;
    inferenceRetryNotice?: boolean;
    visibleInTranscript?: boolean;
    interruptionReason?: FastAgentInterruptionReason;
    ts?: number;
  }) =>
    persistCanonicalMessage(
      {
        ...event,
        turnId,
        ts: ts ?? nativeMessage?.completedAtMs ?? Date.now(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
        role: 'assistant',
        contentBlocks: [
          { type: 'text', text: reply.message },
          ...buildDataVisualizationBlocks(reply.charts),
        ],
        metadata: {
          visibleInTranscript,
          purpose: reply.purpose,
          ...(voiceMode ? { voiceCommentary: true } : {}),
          ...(inferenceRetryNotice
            ? {
                inferenceRetryNotice: true,
                inferenceRetryActive: reply.purpose === 'progress',
                ...(reply.purpose === 'progress'
                  ? {
                      [INFERENCE_RETRY_STATE_METADATA_KEY]:
                        currentInferenceRetryState() ?? undefined,
                    }
                  : {}),
              }
            : {}),
          ...(interruptionReason ? { interruptionReason } : {}),
          ...(setupTurnFailed && reply.purpose === 'closeout'
            ? { setupTurnFailed: true }
            : {}),
          ...(platformMessageId ? { platformMessageId } : {}),
        },
        payload: {
          purpose: reply.purpose,
          ...(transcriptPayload ?? {}),
          ...(reply.imageArtifactIds?.length
            ? { imageArtifactIds: reply.imageArtifactIds }
            : {}),
          ...(reply.videoArtifactIds?.length
            ? { videoArtifactIds: reply.videoArtifactIds }
            : {}),
          ...(reply.kickoff ? { kickoff: true } : {}),
          ...(reply.taskNavigation ? { taskNavigation: true } : {}),
        },
        source: conversation.surface,
        nativeSessionId: nativeMessage?.sessionId ?? activeOpenCodeSessionId,
        nativeMessageId: nativeMessage?.id ?? null,
      },
      true,
    );
  const beginCanonicalToolEvent = async ({
    title,
    args,
    nativeSessionId,
    mcpServerName = null,
    mcpToolName = null,
    kind = mcpServerName && mcpToolName ? 'mcp' : 'tool',
  }: {
    title: string;
    args: Record<string, unknown>;
    nativeSessionId?: string | null;
    mcpServerName?: string | null;
    mcpToolName?: string | null;
    kind?: string;
  }) => {
    const ordinal = nextToolOrdinal++;
    const toolCallId = `${turnId}:tool:${ordinal}`;
    const isMcp = Boolean(mcpServerName && mcpToolName);
    const visibleInTranscript =
      title !== FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReply &&
      title !== FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReaction;
    const privatePersonalization =
      title === FAST_AGENT_NATIVE_TOOL_NAMES.updatePersonalization;
    const privateBrainRead =
      currentSessionPrivacy === 'private' && mcpServerName === BRAIN_MCP_ID;
    const privateIntegrationCall = availableIntegrations.some(
      (integration) =>
        integration.id === mcpServerName &&
        integration.dataPolicy === 'private',
    );
    const canonicalEvent = allocateCanonicalEvent(`tool:${ordinal}`);
    await persistCanonicalMessage(
      {
        ...canonicalEvent,
        turnId,
        ts: Date.now(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolCall,
        role: 'tool',
        contentBlocks: [],
        metadata: { visibleInTranscript },
        payload: {
          toolCallId,
          title,
          kind,
          status: 'in_progress',
          isExecute: false,
          isRead: kind === 'read',
          isMcp,
          isRoomoteNativeTool: !isMcp,
          mcpServerName,
          mcpToolName,
          serverName: mcpServerName,
          toolName: mcpToolName ?? title,
          command: null,
          rawInput: {
            arguments:
              privatePersonalization ||
              privateBrainRead ||
              privateIntegrationCall
                ? {}
                : args,
          },
        },
        source: conversation.surface,
        nativeSessionId: nativeSessionId ?? activeOpenCodeSessionId,
      },
      true,
    );
    return {
      ordinal,
      toolCallId,
      title,
      args,
      isMcp,
      mcpServerName,
      mcpToolName,
      kind,
      visibleInTranscript,
      canonicalEvent,
    };
  };
  const finishCanonicalToolEvent = async (
    event: Awaited<ReturnType<typeof beginCanonicalToolEvent>>,
    result: unknown,
    nativeSessionId?: string | null,
  ) => {
    const failed =
      result !== null &&
      typeof result === 'object' &&
      'success' in result &&
      result.success === false;
    const privatePersonalization =
      event.title === FAST_AGENT_NATIVE_TOOL_NAMES.updatePersonalization;
    const privateBrainRead =
      currentSessionPrivacy === 'private' &&
      event.mcpServerName === BRAIN_MCP_ID;
    const privateIntegrationCall = availableIntegrations.some(
      (integration) =>
        integration.id === event.mcpServerName &&
        integration.dataPolicy === 'private',
    );
    const { output, truncated } =
      privatePersonalization || privateBrainRead || privateIntegrationCall
        ? {
            output: failed
              ? privateBrainRead
                ? 'Brain read failed'
                : privateIntegrationCall
                  ? 'Private integration call failed'
                  : 'Personalization was not updated'
              : privateBrainRead
                ? 'Brain read completed'
                : privateIntegrationCall
                  ? 'Private integration call completed'
                  : 'Personalization updated',
            truncated: false,
          }
        : serializeFastAgentToolOutput(result);
    if (output) modelAuthorizationDialogue.push({ role: 'tool', text: output });
    await persistCanonicalMessage(
      {
        ...event.canonicalEvent,
        turnId,
        ts: Date.now(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolResult,
        role: 'tool',
        contentBlocks: output ? [{ type: 'text', text: output }] : [],
        metadata: { visibleInTranscript: event.visibleInTranscript, truncated },
        payload: {
          toolCallId: event.toolCallId,
          title: event.title,
          kind: event.kind,
          status: failed ? 'failed' : 'completed',
          isExecute: false,
          isRead: event.kind === 'read',
          isMcp: event.isMcp,
          isRoomoteNativeTool: !event.isMcp,
          mcpServerName: event.mcpServerName,
          mcpToolName: event.mcpToolName,
          serverName: event.mcpServerName,
          toolName: event.mcpToolName ?? event.title,
          command: null,
          exitCode: null,
          output,
          rawInput: {
            arguments:
              privatePersonalization ||
              privateBrainRead ||
              privateIntegrationCall
                ? {}
                : event.args,
          },
        },
        source: conversation.surface,
        nativeSessionId: nativeSessionId ?? activeOpenCodeSessionId,
      },
      true,
    );
  };
  const postRecordedSystemCloseout = async (
    message: string,
    post: () => Promise<void>,
    purpose: 'closeout' | 'clarification' = 'closeout',
  ) => {
    startSurfaceActivity();
    const call = await beginCanonicalToolEvent({
      title: FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReply,
      args: { purpose, message },
    });
    try {
      await post();
    } catch (error) {
      await finishCanonicalToolEvent(call, {
        success: false,
        error: formatErrorForLog(error),
      });
      throw error;
    }
    await finishCanonicalToolEvent(call, { success: true, delivered: true });
  };
  const canonicalSubagentEvents = new Map<
    string,
    { eventId: string; turnSeq: number }
  >();
  const persistOpenCodeTaskPart = async (part: NonTaskOpenCodeTaskPart) => {
    const eventKey = `${part.sessionId}:${part.messageId}:${part.toolCallId}`;
    let canonicalEvent = canonicalSubagentEvents.get(eventKey);
    if (!canonicalEvent) {
      canonicalEvent = allocateCanonicalEvent(
        `subagent:${part.messageId}:${part.partId}`,
      );
      canonicalSubagentEvents.set(eventKey, canonicalEvent);
    }

    const terminal = part.status !== 'in_progress';
    const rawOutput = part.output ?? part.error ?? '';
    const { text: output, truncation } = truncateAcpOutputText(
      typeof rawOutput === 'string'
        ? rawOutput
        : stringifyFastAgentToolOutput(rawOutput),
      FAST_AGENT_CANONICAL_TOOL_OUTPUT_MAX_CHARS,
    );
    const truncated = truncation !== null;
    const payload = {
      sessionId: part.sessionId,
      turnId: part.messageId,
      toolCallId: part.toolCallId,
      kind: 'subagent',
      title: part.title,
      status: part.status,
      isExecute: false,
      isRead: false,
      isMcp: false,
      mcpServerName: null,
      mcpToolName: null,
      command: null,
      isSubagentSpawn: true,
      senderThreadId: part.sessionId,
      receiverThreadIds: [],
      agentType: part.agentType ?? null,
      rawInput: part.input,
      ...(terminal ? { exitCode: null, output } : {}),
    };

    await persistCanonicalMessage({
      ...canonicalEvent,
      turnId,
      ts: Date.now(),
      eventType: terminal
        ? ACP_ENVELOPE_EVENT_TYPES.ToolResult
        : ACP_ENVELOPE_EVENT_TYPES.ToolCall,
      role: 'tool',
      contentBlocks: terminal && output ? [{ type: 'text', text: output }] : [],
      metadata: {
        visibleInTranscript: true,
        ...(terminal ? { truncated } : {}),
      },
      payload,
      source: conversation.surface,
      nativeSessionId: part.sessionId,
      nativeMessageId: part.messageId,
    });
  };

  const replaceInferenceRetryReply = async (
    reply: FastAgentReply,
    bestEffort = false,
    onDelivered?: () => void,
    interruptionReason?: FastAgentInterruptionReason,
    surfaceReply = reply,
  ): Promise<boolean> => {
    if (!inferenceRetryCanonicalEvent) {
      return false;
    }

    const retryEvent = inferenceRetryCanonicalEvent;
    const retryMessageIndex = inferenceRetryMessageIndex;
    const noticeTs =
      reply.purpose === 'progress'
        ? inferenceRecoveryEpisodeStartedAt
        : undefined;
    if (!inferenceRetryReply || !adapter.replaceReply) {
      if (
        retryMessageIndex !== undefined &&
        retryMessageIndex >= mirroredMessageCount
      ) {
        turnVisibleMessages.splice(retryMessageIndex, 1);
      }
      inferenceRetryNoticeVisible = false;
      await persistAssistantReply({
        reply,
        event: retryEvent,
        inferenceRetryNotice: true,
        visibleInTranscript: false,
        interruptionReason,
        ts: noticeTs,
      });
      return false;
    }

    let replacement: FastAgentReplyHandle | void;
    try {
      replacement = await adapter.replaceReply(
        inferenceRetryReply,
        surfaceReply,
      );
      onDelivered?.();
    } catch (error) {
      if (!bestEffort) {
        await persistAssistantReply({
          reply,
          event: retryEvent,
          inferenceRetryNotice: true,
          interruptionReason,
          ts: noticeTs,
        });
        throw error;
      }
      console.warn(
        `[Fast Agent] Failed to replace inference retry notice: ${formatErrorForLog(error)}`,
      );
      if (
        retryMessageIndex !== undefined &&
        retryMessageIndex >= mirroredMessageCount
      ) {
        turnVisibleMessages.splice(retryMessageIndex, 1);
      }
      inferenceRetryNoticeVisible = false;
      await persistAssistantReply({
        reply,
        event: retryEvent,
        inferenceRetryNotice: true,
        visibleInTranscript: false,
        interruptionReason,
        ts: noticeTs,
      });
      return false;
    }
    inferenceRetryReply = replacement || inferenceRetryReply;
    if (inferenceRetryMessageIndex !== undefined) {
      turnVisibleMessages[inferenceRetryMessageIndex] =
        buildAssistantTextMessage(reply.message);
    }
    if (inferenceRetryCanonicalEvent) {
      await persistAssistantReply({
        reply,
        event: retryEvent,
        platformMessageId: inferenceRetryReply.messageId,
        inferenceRetryNotice: true,
        interruptionReason,
        ts: noticeTs,
      });
    }
    return true;
  };

  const disposeSurface = () => {
    surfaceDisposed = true;
    surfaceReplyStream.dispose();
    return adapter.activity?.dispose() ?? Promise.resolve();
  };
  let surfaceSettlement: Promise<void> | undefined;
  const finishSurface = () => {
    const lost =
      turnLockSignal?.reason instanceof FastAgentTurnLockLostError ||
      signal?.reason instanceof FastAgentTurnLockLostError;
    if (lost)
      return disposeSurface().catch((error) => {
        console.warn(
          `[Fast Agent] Failed to dispose surface activity: ${formatErrorForLog(error)}`,
        );
      });
    surfaceSettlement ??= (async () => {
      await surfaceReplyStream.close();
      if (surfaceDisposed) return;
      if (surfaceActivityStarted) {
        await adapter.activity?.settle({ keepProcessing: false });
      } else {
        await adapter.activity?.dispose();
      }
    })().catch((error) => {
      console.warn(
        `[Fast Agent] Failed to settle surface activity: ${formatErrorForLog(error)}`,
      );
    });
    return surfaceSettlement;
  };
  const unregisterActivity =
    turnLockSignal && (adapter.activity || adapter.createReplyStream)
      ? registerFastAgentTurnActivity(turnLockSignal, {
          settle: async () => {
            await finishSurface();
          },
          dispose: disposeSurface,
        })
      : undefined;
  const abortActivity = () => {
    void finishSurface();
  };
  signal?.addEventListener('abort', abortActivity, { once: true });
  let visibleUpdatePosted = false;
  const holdFallbackAnnouncements =
    (platformEvent && !requiredSetupEvent) ||
    adapter.holdModelSwitchAnnouncements === true;
  const heldFallbackAnnouncements: string[] = [];
  let userAttention: {
    kind: 'result_ready' | 'input_needed';
    presentationKind: 'response' | 'error' | 'input';
    eventId: string;
    message?: string;
    manual: boolean;
  } = {
    kind: 'result_ready',
    presentationKind: 'response',
    eventId: turnId,
    manual:
      turnSource === 'human' ||
      (turnSource === 'platform_event' &&
        platformEventKind === 'delegated_task' &&
        !automationReport),
  };
  let userAttentionReady = false;
  const notifyUserAttention = async () => {
    if (!userAttentionReady) return;
    try {
      await adapter.notifyUserAttention?.(userAttention);
    } catch (error) {
      console.warn(
        `[Fast Agent] Failed to notify user attention: ${formatErrorForLog(error)}`,
      );
    }
  };
  if (signal?.aborted || turnLockSignal?.aborted) {
    await disposeSurface().catch((error) => {
      console.warn(
        `[Fast Agent] Failed to dispose surface activity: ${formatErrorForLog(error)}`,
      );
    });
  } else if (!allowSilentAmbientReply || addressedToRoomote) {
    startSurfaceActivity();
  }

  try {
    if (substantiveHumanInput) {
      turnVisibleMessages.push(
        buildUserTextMessage(normalizeThreadText(question)),
      );
    }
    const [
      availableEnvironments,
      activeRepositories,
      taskModelOptions,
      session,
      discoveredIntegrations,
      currentUser,
      agentBehaviorSettings,
      nativeIntegrationCatalog,
    ] = await Promise.all([
      getAvailableEnvironments(),
      getActiveRepositoryCatalog().catch((error) => {
        degradedContextComponents.add('repository_catalog');
        console.warn(
          `[Fast Agent] Active repository catalog unavailable: ${formatErrorForLog(error)}`,
        );
        return null;
      }),
      getDeploymentTaskModelOptions().catch((error) => {
        degradedContextComponents.add('task_model_catalog');
        console.warn(
          `[Fast Agent] Task model options unavailable: ${formatErrorForLog(error)}`,
        );
        return {
          models: [],
          defaultModelId: undefined,
          codeReviewModelId: undefined,
          codingModelRoutingRules: [],
        };
      }),
      getOrCreateFastAgentSession({
        userId,
        conversation: canonicalConversation ?? conversation,
        ...(turnSource === 'human' ? { chatInitiationOrder } : {}),
        ...(turnSource === 'human' && conversation.surface !== 'automation'
          ? {
              userInitiated: {
                surface: conversation.surface,
                trigger: 'message' as const,
              },
            }
          : {}),
      }),
      listFastAgentIntegrations(
        { userId, apiBaseUrl },
        adapter.resolveMcpServerConfigs,
      ).catch((error) => {
        degradedContextComponents.add('integration_catalog');
        console.warn(
          `[Fast Agent] Deployment MCP servers unavailable: ${formatErrorForLog(error)}`,
        );
        return [];
      }),
      platformEvent && !serviceCredentialPlatformActorUserId
        ? Promise.resolve({
            displayName: null,
            githubLogin: null,
            isAdmin: false,
            serviceCredentialToolsEnabled: false,
          })
        : getFastAgentUserIdentity(
            serviceCredentialPlatformActorUserId ?? userId,
          ).catch((error) => {
            degradedContextComponents.add('user_identity');
            console.warn(
              `[Fast Agent] User identity unavailable: ${formatErrorForLog(error)}`,
            );
            return {
              displayName: null,
              githubLogin: null,
              isAdmin: false,
              serviceCredentialToolsEnabled: false,
            };
          }),
      db.query.deploymentSettings
        .findFirst({
          columns: {
            globalAgentInstructions: true,
            workspaceRoutingSettings: true,
          },
        })
        .catch((error) => {
          degradedContextComponents.add('agent_guidance');
          console.warn(
            `[Fast Agent] Shared agent guidance unavailable: ${formatErrorForLog(error)}`,
          );
          return undefined;
        }),
      listNativeIntegrationsForFast({ userId }).catch((error) => {
        degradedContextComponents.add('native_integration_catalog');
        console.warn(
          `[Fast Agent] Built-in integration catalog unavailable: ${formatErrorForLog(error)}`,
        );
        return [];
      }),
    ]);
    const priorAssistant = session.compatibilityMessages
      .filter((message) => message.role === 'assistant')
      .at(-1);
    modelAuthorizationModels = taskModelOptions.models;
    priorAssistantMessage = priorAssistant
      ? extractModelMessageText(priorAssistant).join('\n')
      : undefined;
    const [personalizationContext, availableSkills] = await Promise.all([
      platformEvent
        ? null
        : resolveFastAgentPersonalizationContext({
            conversationId: session.id,
            userId,
          }).catch((error) => {
            console.warn(
              `[Fast Agent] User personalization unavailable: ${formatErrorForLog(error)}`,
            );
            return null;
          }),
      loadFastAgentPromptSkillCatalog(
        createFastAgentPromptSkillCatalogSources({
          allowedEnvironmentIds: availableEnvironments.map(
            (environment) => environment.id,
          ),
          userId,
        }),
      )
        .then((catalog) => {
          for (const warning of catalog.warnings) {
            console.warn(`[Fast Agent] Prompt skill catalog: ${warning}`);
          }
          return catalog;
        })
        .catch((error) => {
          degradedContextComponents.add('skill_catalog');
          console.warn(
            `[Fast Agent] Prompt skill catalog unavailable: ${formatErrorForLog(error)}`,
          );
          return null;
        }),
    ]);
    if (model === undefined) model = session.model;
    if (reasoningEffort === undefined)
      reasoningEffort = session.reasoningEffort;
    let modelRuntimeEnv: Record<string, string> = {};
    try {
      modelRuntimeEnv = await resolveEffectiveModelRuntimeEnv();
    } catch {
      // A missing or unavailable fallback config preserves existing behavior.
    }
    let orchestrationFallbacks = readModelFallbackChain(
      modelRuntimeEnv,
      'orchestration',
    );
    const failedOrchestrationModels: string[] = [];
    const resolveActiveOrchestrationModel = () => {
      const active =
        model ??
        modelRuntimeEnv.R_ORCHESTRATION_MODEL ??
        modelRuntimeEnv.R_MODEL;
      return active ? resolveTaskModelIdAlias(active) : undefined;
    };
    const nextOrchestrationFallback = () => {
      const activeModel = resolveActiveOrchestrationModel();
      return activeModel
        ? resolveNextModelFallback(
            orchestrationFallbacks,
            activeModel,
            failedOrchestrationModels,
          )
        : null;
    };
    triedOrchestrationModels = () => {
      const activeModel = resolveActiveOrchestrationModel();
      return activeModel
        ? [...failedOrchestrationModels, activeModel]
        : failedOrchestrationModels;
    };
    let storedSelection: FastAgentModelSelection = {
      model: session.model,
      reasoningEffort: session.reasoningEffort,
    };
    let latestSwitchOrigin: FastAgentModelSelection | null = null;
    let chainExhausted = false;
    let settledDurableRetries = 0;
    let settledLoopRetries = 0;
    let loopRetries = 0;
    let promptProviderRetries = 0;
    const countActiveModelRetries = () =>
      loopRetries -
      settledLoopRetries +
      (durableRetriesConsumed - settledDurableRetries) +
      promptProviderRetries;
    currentInferenceRetryState = () => {
      const modelId = resolveActiveOrchestrationModel();
      return modelId ? { modelId, settledParks: settledDurableRetries } : null;
    };
    restoreSessionModel = async (error) => {
      const expectedStoredModel = storedSelection.model;
      if (expectedStoredModel === null) return;
      if (
        !chainExhausted &&
        (error.failure.reason === 'content_filter' ||
          isRequestBoundInferenceError(error.cause))
      ) {
        return;
      }
      try {
        const origin = await loadFastAgentModelFallbackOrigin({
          conversationId: session.id,
          activeModelId: expectedStoredModel,
        });
        if (!origin || origin.model === expectedStoredModel) return;
        const removed =
          origin.model !== null &&
          !degradedContextComponents.has('task_model_catalog') &&
          !taskModelOptions.models.some(
            ({ id }) => id === resolveTaskModelIdAlias(origin.model!),
          );
        await restoreFastAgentConversationModel({
          conversationId: session.id,
          expectedModel: expectedStoredModel,
          ...(removed ? { model: null, reasoningEffort: null } : origin),
        });
      } catch (restoreError) {
        console.error(
          `[Fast Agent] Failed to return the session to its starting model: ${formatErrorForLog(restoreError)}`,
        );
      }
    };
    currentSessionPrivacy = session.privacy ?? 'shared';
    currentPrivateOwnerUserId = session.privateOwnerUserId ?? null;
    privateSessionsExperimentEnabled =
      currentSessionPrivacy === 'private'
        ? await isPrivateSessionsExperimentEnabled()
        : false;
    availableIntegrations = selectFastRoomoteChannelTools({
      integrations: discoveredIntegrations,
      conversation,
      currentMessageReactable,
    });
    availableIntegrations = availableIntegrations.filter(
      (integration) =>
        integration.dataPolicy !== 'private' ||
        (currentSessionPrivacy === 'private' &&
          privateSessionsExperimentEnabled &&
          currentPrivateOwnerUserId === userId),
    );
    if (currentSessionPrivacy === 'private') {
      availableIntegrations = availableIntegrations
        .filter(
          (integration) =>
            !isMemoryMcpServer(integration.id) ||
            integration.id === BRAIN_MCP_ID,
        )
        .map((integration) =>
          integration.id === BRAIN_MCP_ID
            ? {
                ...integration,
                tools: integration.tools.filter(
                  (tool) => tool.name !== 'synthesize',
                ),
              }
            : integration,
        );
    }
    canonicalConversationId = session.id;
    const previousAttempt =
      resumedAfterInterruption || resumedAfterInferenceRetry
        ? await loadFastAgentTurnAttemptSummary(session.id, turnId)
        : null;
    if (previousAttempt) {
      nextAssistantOrdinal = previousAttempt.next.assistantOrdinal;
      nextToolOrdinal = previousAttempt.next.toolOrdinal;
      nextRetryNoticeOrdinal = previousAttempt.next.retryNoticeOrdinal;
      nextTurnSeq = previousAttempt.next.turnSeq;
      failedOrchestrationModels.push(
        ...previousAttempt.failedOrchestrationModelIds,
      );
      settledDurableRetries = Math.min(
        previousAttempt.parksConsumedAtLastSwitch ?? 0,
        durableRetriesConsumed,
      );
    }
    const inheritedRetryNotice =
      durableAdmission &&
      (resumedAfterInterruption || resumedAfterInferenceRetry)
        ? await findFastAgentActiveInferenceRetryNotice(
            session.id,
            turnId,
          ).catch((error) => {
            console.warn(
              `[Fast Agent] Failed to look up the inherited inference retry notice: ${formatErrorForLog(error)}`,
            );
            return null;
          })
        : null;
    if (inheritedRetryNotice) {
      inferenceRetryAttempted = true;
      inferenceRetryCanonicalEvent = {
        eventId: inheritedRetryNotice.eventId,
        turnSeq: nextTurnSeq++,
      };
      nextRetryNoticeOrdinal += 1;
      inferenceRetryReply = inheritedRetryNotice.platformMessageId
        ? { messageId: inheritedRetryNotice.platformMessageId }
        : undefined;
      inferenceRetryNoticeVisible = inheritedRetryNotice.visibleInTranscript;
      inferenceRecoveryEpisodeStartedAt = inheritedRetryNotice.ts;
      const { retryState } = inheritedRetryNotice;
      if (retryState) {
        settledDurableRetries =
          retryState.modelId === resolveActiveOrchestrationModel()
            ? Math.min(
                Math.max(settledDurableRetries, retryState.settledParks),
                durableRetriesConsumed,
              )
            : durableRetriesConsumed;
      }
      if (inheritedRetryNotice.platformMessageId) {
        reportedInferenceNotices.add(inheritedRetryNotice.text);
      }
    } else {
      await reconcileFastAgentInferenceRetryNotices(
        session.id,
        'next_turn_reconcile',
        durableAdmission ? { excludeEventId: durableAdmission.eventId } : {},
      ).catch((error) => {
        console.warn(
          `[Fast Agent] Failed to reconcile interrupted inference retry notices: ${formatErrorForLog(error)}`,
        );
      });
    }
    if (substantiveHumanInput) {
      await beginFastTurnStatusJudgment(session.id, turnId).catch((error) => {
        console.warn(
          `[sessions] Failed to invalidate the prior status judgment: ${formatErrorForLog(error)}`,
        );
      });
    }
    await setFastSessionResponding(
      session.id,
      true,
      () => !signal?.aborted,
    ).catch((error) => {
      console.warn(
        `[sessions] Failed to mark session active: ${formatErrorForLog(error)}`,
      );
    });
    respondingLeaseRenewalTimer = setInterval(() => {
      if (signal?.aborted) return;
      respondingLeaseRenewal = respondingLeaseRenewal.then(async () => {
        if (signal?.aborted) return;
        await renewFastSessionRespondingLease(session.id).catch((error) => {
          console.warn(
            `[sessions] Failed to renew session responding lease: ${formatErrorForLog(error)}`,
          );
        });
        if (durableAdmission && durableTurnReplayable) {
          await renewFastAgentDurableTurnClaim(durableAdmission.eventId).catch(
            (error) => {
              console.warn(
                `[Fast Agent] Failed to renew durable turn claim: ${formatErrorForLog(error)}`,
              );
            },
          );
        }
      });
    }, FAST_RESPONDING_LEASE_RENEW_MS);
    respondingLeaseRenewalTimer.unref();
    durableOpenCodeSessionId = session.openCodeSessionId;
    activeOpenCodeSessionId = session.openCodeSessionId;
    diagnostics.setCanonicalConversationId(session.id);
    const unresolvedRequest = substantiveHumanInput
      ? await findFastAgentUnresolvedRequest(session.id).catch((error) => {
          console.warn(
            `[Fast Agent] Failed to look up an unresolved request: ${formatErrorForLog(error)}`,
          );
          return null;
        })
      : null;
    const userPromptTs =
      previousAttempt?.prompt?.ts ?? platformEventTimestampMs ?? Date.now();
    const replay = resumedAfterInterruption || resumedAfterInferenceRetry;
    const savedModelDialogue = replay
      ? await loadFastAgentModelAuthorizationSnapshot(session.id, turnId)
      : null;
    if (savedModelDialogue)
      modelAuthorizationDialogue = savedModelDialogue.map((message) => ({
        ...message,
      }));
    if (substantiveHumanInput && !savedModelDialogue) {
      let historyAvailable = true;
      if (!replay || previousAttempt?.prompt) {
        modelAuthorizationDialogue = await listFastAgentModelRequestDialogue({
          conversationId: session.id,
          beforeTs: userPromptTs,
          currentEventId: `${turnId}:user`,
          currentTurnId: turnId,
          requireAnchor: replay,
        }).catch((error) => {
          historyAvailable = false;
          degradedContextComponents.add('model_request_context');
          console.warn(
            `[Fast Agent] Model request dialogue unavailable: ${formatErrorForLog(error)}`,
          );
          return [];
        });
      }
      if (
        !replay &&
        historyAvailable &&
        modelAuthorizationDialogue.length === 0
      ) {
        modelAuthorizationDialogue = threadContext
          .filter(
            (message) =>
              currentMessageId && Number(message.ts) < Number(currentMessageId),
          )
          .map((message) => ({
            role:
              slackRoomoteUserId && message.user === slackRoomoteUserId
                ? 'assistant'
                : message.bot_id
                  ? 'untrusted'
                  : 'user',
            text: message.text,
          }));
      }
      modelAuthorizationDialogue.push({ role: 'user', text: question });
    }
    const userEvent = previousAttempt?.prompt
      ? { eventId: `${turnId}:user`, turnSeq: previousAttempt.prompt.turnSeq }
      : allocateCanonicalEvent('user');
    const userMessageResult = await persistCanonicalMessage(
      {
        ...userEvent,
        turnId,
        ts: userPromptTs,
        eventType: ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
        role: 'user',
        contentBlocks: buildFastAgentUserContentBlocks(
          normalizeThreadText(question),
          images,
        ),
        metadata: {
          visibleInTranscript: substantiveHumanInput,
          turnSource,
          ...(voiceMode ? { voiceTurn: 'spoken_request' } : {}),
          ...(reactionInput
            ? { inputKind: FAST_AGENT_REACTION_INPUT_TYPE }
            : {}),
          ...(platformEvent ? { platformEventKind } : {}),
          ...(unresolvedRequest
            ? { resumesTurnId: unresolvedRequest.turnId }
            : {}),
          userId,
          ...(currentMessageId ? { clientMessageId: currentMessageId } : {}),
          ...(senderDisplayName ? { userName: senderDisplayName } : {}),
          ...(senderDisplayName ? { senderDisplayName } : {}),
          ...(senderExternalId ? { senderExternalId } : {}),
        },
        payload: {},
        source: conversation.surface,
      },
      true,
    );
    diagnostics.recordInitialHumanTurn(
      substantiveHumanInput ? userMessageResult?.initialHumanTurn : false,
    );
    if (modelAuthorizationDialogue.length && !savedModelDialogue)
      await persistFastAgentModelAuthorizationSnapshot(
        session.id,
        turnId,
        snapshotModelRequestDialogue(
          modelAuthorizationDialogue,
          modelAuthorizationModels,
        ),
      );
    if (
      substantiveHumanInput ||
      (platformEvent && platformEventKind === 'automation')
    ) {
      void refreshFastAgentSessionTitleWithRetry({
        sessionId: session.id,
        userId,
      }).then((result) => {
        const generated = result.status === 'updated' ? result : null;
        return adapter.activity?.updateTitle?.(generated?.title ?? null, {
          iconEmoji: generated?.iconEmoji ?? null,
          titleChanged: generated?.titleChanged,
        });
      });
    }
    const sessionActiveTasks = await getActiveFastAgentTasks(session.id);
    const sessionGoal = await getSessionGoalForConversation(session.id);
    const resolvedActiveTasks = [
      ...new Map(
        [...activeTasks, ...sessionActiveTasks].map((task) => [
          task.taskId,
          task,
        ]),
      ).values(),
    ];
    const currentTasks = new Map(
      resolvedActiveTasks.map((task) => [task.taskId, task]),
    );
    taskMessageGuard.restore(previousAttempt?.events ?? [], [
      ...currentTasks.keys(),
    ]);
    const currentMessageSender = platformEvent
      ? undefined
      : {
          slackUserId: senderExternalId,
          displayName:
            senderDisplayName?.trim() || currentUser.displayName || undefined,
          githubLogin: currentUser.githubLogin || undefined,
        };
    const collectUserMessageTexts = (): string[] =>
      modelAuthorizationDialogue
        .filter((message) => message.role === 'user')
        .map((message) => message.text);
    const {
      bootstrapMessages,
      turnMessages,
      bootstrapThreadContextPresent,
      turnThreadContextPresent,
    } = buildFastAgentMessages({
      question,
      currentMessageAgentContext,
      threadContext,
      compatibilityMessages: session.compatibilityMessages,
      currentMessageTs: currentMessageId,
      currentMessageSender,
      surface: conversation.surface,
      reactionInput,
      turnSource,
      slackRoomoteUserId,
      unresolvedRequest,
      resumedAfterInterruption,
      resumedAfterInferenceRetry,
      previousAttempt,
      voiceMode,
    });
    const releaseVersion = resolveRoomoteReleaseVersion(
      Env.RELEASE_PRODUCT_VERSION,
      Env.RELEASE_VERSION,
      packageJson.version,
    );
    const {
      sessionId: toolApprovalSessionId,
      ownerUserId: toolApprovalOwnerUserId,
      deciderUserId: toolApprovalDeciderUserId,
    } = await resolveFastAgentToolApprovalSession(session.id, userId);
    const toolApprovalRules = await resolveFastAgentToolApprovalRules({
      integrations: availableIntegrations,
      sessionId: toolApprovalSessionId,
      ownerUserId: toolApprovalOwnerUserId,
    });
    const system = buildFastAgentSystemPrompt({
      availableEnvironments,
      activeRepositories,
      availableSkills,
      availableTaskModels: taskModelOptions.models,
      defaultTaskModelId: taskModelOptions.defaultModelId,
      availableIntegrations,
      nativeIntegrationCatalog,
      activeTasks: resolvedActiveTasks,
      sessionGoal,
      surface: conversation.surface,
      turnSource,
      input: humanInput,
      platformEventHandling,
      platformEventVisibility,
      platformEventKind,
      automationLaunchCriteriaRequired: automationLaunchGateRequired,
      automationLaunchCriteriaExperimentEnabled,
      automationReport,
      ...(taskCommunicationTriage ? { taskCommunicationTriage } : {}),
      taskCommunicationTriageEnabled,
      retryTaskStartAvailable: Boolean(adapter.retryTaskStart),
      allowSilentAmbientReply,
      peerDirectedTurn: resolvedPeerDirectedTurn,
      addressedToRoomote,
      implicitAutomationOffersEnabled: !Env.R_FAST_AUTOMATION_OFFERS_DISABLED,
      releaseVersion,
      commitSha: process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA,
      appEnv: Env.R_APP_ENV,
      ...(setupSnapshot ? { setupSnapshot } : {}),
      setupSession,
      serviceCredentialToolsEnabled: currentUser.serviceCredentialToolsEnabled,
      addRemoteMcpEnabled: !platformEvent,
      personalizationContext,
      globalAgentInstructions: agentBehaviorSettings?.globalAgentInstructions,
      workspaceRoutingRules:
        agentBehaviorSettings?.workspaceRoutingSettings?.rules,
      privacy: currentSessionPrivacy,
      codingModelRoutingRules: taskModelOptions.codingModelRoutingRules,
      userIsAdmin: currentUser.isAdmin,
      ...resolveRAnalysisPreflight({ attachmentTexts, availableEnvironments }),
    });
    diagnostics.recordPromptContext({
      systemPromptChars: system.length,
      environmentCount: availableEnvironments.length,
      integrationCount: availableIntegrations.length,
      integrationToolCount: availableIntegrations.reduce(
        (count, integration) => count + integration.tools.length,
        0,
      ),
      activeTaskCount: resolvedActiveTasks.length,
      promptSkillCount: availableSkills?.skills.length,
    });
    const resumedWithVisibleModelReply = Boolean(
      previousAttempt?.events.some(
        (event) =>
          event.kind === 'reply' &&
          (event.purpose === 'ack' ||
            (event.purpose === 'progress' && !event.inferenceRetryNotice)),
      ),
    );
    visibleUpdatePosted = resumedWithVisibleModelReply;
    let nativeToolInvoked = false;
    const noteActiveModelProgress = () => {
      chainExhausted = false;
      settledDurableRetries = durableRetriesConsumed;
      promptProviderRetries = 0;
      if (nativeToolInvoked) settledLoopRetries = loopRetries;
    };
    let retriedTaskStart = false;
    let automationWorkDelegated = Boolean(
      (platformEventKind === 'automation' || automationReport) &&
      previousAttempt &&
      hasRecordedSuccessfulTaskLaunch(previousAttempt.events),
    );
    const mirrorPendingMessages = async (strict = false) => {
      const pending = turnVisibleMessages.slice(mirroredMessageCount);
      if (pending.length === 0) return;
      try {
        await appendFastAgentVisibleMessages({
          sessionId: session.id,
          messages: pending,
        });
        mirroredMessageCount = turnVisibleMessages.length;
      } catch (error) {
        if (strict) throw error;
        console.error(
          `[Fast Agent] Failed to mirror visible messages for N-1 rollback: ${formatErrorForLog(error)}`,
        );
      }
    };

    const withHeldAnnouncements = (reply: FastAgentReply): FastAgentReply =>
      heldFallbackAnnouncements.length > 0
        ? {
            ...reply,
            message: [...heldFallbackAnnouncements, reply.message].join('\n\n'),
          }
        : reply;
    const postReplyWithFallbackAnnouncements = async (
      reply: FastAgentReply,
    ) => {
      const posted = await adapter.postReply(withHeldAnnouncements(reply));
      heldFallbackAnnouncements.length = 0;
      return posted;
    };
    const postReply = async (
      reply: FastAgentReply,
      mirrorImmediately = false,
      nativeMessage?: NonTaskOpenCodeCompletedMessage | null,
      instructionVersion = currentInstructionVersion,
      streamedEvent?: { eventId: string; turnSeq: number },
    ) => {
      startSurfaceActivity();
      const eligibleReply =
        automationWorkDelegated &&
        (platformEventKind === 'automation' || automationReport) &&
        reply.purpose === 'closeout'
          ? { ...reply, kickoff: true }
          : reply;
      const replyWithImages = {
        ...eligibleReply,
        ...(!eligibleReply.imageArtifactIds?.length &&
        defaultImageArtifactIds.length
          ? { imageArtifactIds: defaultImageArtifactIds }
          : {}),
        ...(!eligibleReply.charts?.length && defaultCharts.length
          ? { charts: defaultCharts }
          : {}),
      };
      const replacedRetry = await replaceInferenceRetryReply(
        replyWithImages,
        true,
        () => {
          heldFallbackAnnouncements.length = 0;
          diagnostics.recordVisibleReply();
        },
        undefined,
        withHeldAnnouncements(replyWithImages),
      );
      if (!replacedRetry) {
        const posted =
          (await surfaceReplyStream.deliver(replyWithImages)) ??
          (await postReplyWithFallbackAnnouncements(replyWithImages));
        diagnostics.recordVisibleReply();
        turnVisibleMessages.push(
          buildAssistantTextMessage(replyWithImages.message),
        );
        modelAuthorizationDialogue.push({
          role: 'assistant',
          text: replyWithImages.message,
        });
        await persistAssistantReply({
          reply: replyWithImages,
          event:
            streamedEvent ??
            allocateCanonicalEvent(`assistant:${nextAssistantOrdinal++}`),
          platformMessageId: posted?.messageId,
          nativeMessage,
        });
      }
      inferenceRetryReply = undefined;
      inferenceRetryMessageIndex = undefined;
      inferenceRetryCanonicalEvent = undefined;
      lastVisibleMessage = replyWithImages.message;
      visibleUpdatePosted = true;
      if (
        replyWithImages.purpose === 'closeout' ||
        replyWithImages.purpose === 'clarification'
      ) {
        userAttention = {
          kind:
            replyWithImages.purpose === 'clarification'
              ? 'input_needed'
              : 'result_ready',
          presentationKind:
            replyWithImages.purpose === 'clarification' ? 'input' : 'response',
          eventId: turnId,
          message: replyWithImages.message,
          manual: userAttention.manual,
        };
        userAttentionReady = true;
        closedInstructionVersions.add(instructionVersion);
      }
      if (mirrorImmediately) {
        await mirrorPendingMessages(true);
      }
    };
    const recordChatReaction = async (
      name: string,
      purpose: 'ack' | 'closeout',
      messageId: string,
      instructionVersion = currentInstructionVersion,
    ) => {
      const signature = JSON.stringify([name, purpose, messageId]);
      if (completedChatReactionSignatures.has(signature)) {
        return {
          success: true as const,
          delivered: true,
          duplicate: true,
          closed: isInstructionClosed(instructionVersion),
        };
      }
      completedChatReactionSignatures.add(signature);
      const reactionText = `:${name}:`;
      turnVisibleMessages.push(buildAssistantTextMessage(reactionText));
      await persistCanonicalMessage(
        {
          ...allocateCanonicalEvent(`assistant:${nextAssistantOrdinal++}`),
          turnId,
          ts: Date.now(),
          eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
          role: 'assistant',
          contentBlocks: [{ type: 'text', text: reactionText }],
          metadata: { visibleInTranscript: true },
          payload: { reaction: name, purpose },
          source: conversation.surface,
          nativeSessionId: activeOpenCodeSessionId,
        },
        true,
      );
      visibleUpdatePosted = true;
      if (purpose === 'closeout') {
        closedInstructionVersions.add(instructionVersion);
      }
      return {
        success: true as const,
        delivered: true,
        closed: isInstructionClosed(instructionVersion),
      };
    };
    const postChatReaction = async (
      rawName: string,
      purpose: 'ack' | 'closeout',
      instructionVersion = currentInstructionVersion,
    ) => {
      if (!currentMessageReactable) {
        return {
          success: false as const,
          error:
            'Emoji reactions are unavailable for this input. Use send_chat_reply or ignore_event instead.',
        };
      }
      if (!adapter.postReaction) {
        return {
          success: false as const,
          error: 'Emoji reactions are unavailable on this surface.',
        };
      }
      const name = rawName.replace(/^:+|:+$/g, '');
      if (!name || /\s/.test(name)) {
        return { success: false as const, error: 'Invalid reaction name.' };
      }
      const messageId = currentMessageId ?? conversation.conversationId;
      const signature = JSON.stringify([name, purpose, messageId]);
      if (completedChatReactionSignatures.has(signature)) {
        return recordChatReaction(name, purpose, messageId, instructionVersion);
      }
      throwIfTurnCancelled();
      startSurfaceActivity();
      await adapter.postReaction({ name, purpose, messageId });
      return recordChatReaction(name, purpose, messageId, instructionVersion);
    };

    const reportInferenceRetry = async (
      notice: FastAgentInferenceRetryNotice,
      switchingModel = false,
    ) => {
      inferenceRetryAttempted = true;
      const message = formatFastAgentInferenceRetryNotice(notice);
      const reply = { purpose: 'progress' as const, message };

      inferenceRetryCanonicalEvent ??= allocateCanonicalEvent(
        `retry-notice:${nextRetryNoticeOrdinal++}`,
      );
      const now = Date.now();
      inferenceRecoveryEpisodeStartedAt ??= now;
      inferenceRetryNoticeVisible =
        Boolean(inferenceRetryReply) ||
        (inferenceRetryNoticeVisible && !switchingModel);
      await persistAssistantReply({
        reply,
        event: inferenceRetryCanonicalEvent,
        inferenceRetryNotice: true,
        visibleInTranscript: inferenceRetryNoticeVisible,
        platformMessageId: inferenceRetryReply?.messageId,
        ts: inferenceRecoveryEpisodeStartedAt,
      });

      if (platformEvent || switchingModel) return;

      const projectedRecoveryMs =
        now - inferenceRecoveryEpisodeStartedAt + (notice.delayMs ?? 0);
      if (projectedRecoveryMs < FAST_AGENT_SILENT_RECOVERY_WINDOW_MS) {
        return;
      }

      if (reportedInferenceNotices.has(message)) {
        return;
      }

      reportedInferenceNotices.add(message);
      startSurfaceActivity();
      if (!(await replaceInferenceRetryReply(reply))) {
        inferenceRetryReply =
          (await surfaceReplyStream.deliver(reply)) ??
          (await adapter.postReply(reply)) ??
          undefined;
        inferenceRetryMessageIndex = turnVisibleMessages.length;
        turnVisibleMessages.push(buildAssistantTextMessage(message));
        await persistAssistantReply({
          reply,
          event: inferenceRetryCanonicalEvent,
          platformMessageId: inferenceRetryReply?.messageId,
          inferenceRetryNotice: true,
          ts: inferenceRecoveryEpisodeStartedAt,
        });
        inferenceRetryNoticeVisible = true;
      }
      diagnostics.recordVisibleReply({ assistantResponse: false });
    };
    const reportProviderRetryEvent = async (
      event: NonTaskProviderRetryEvent,
      switchingModel: boolean,
    ) => {
      diagnostics.recordOpenCodeProviderRetry(event.attempt, event.message);
      const pendingDelayMs =
        event.nextRetryAtMs !== undefined
          ? Math.max(0, event.nextRetryAtMs - Date.now())
          : undefined;
      await reportInferenceRetry(
        {
          failure: classifyNonTaskInferenceError(new Error(event.message)),
          attemptNumber: event.attempt,
          ...(pendingDelayMs !== undefined ? { delayMs: pendingDelayMs } : {}),
        },
        switchingModel,
      );
    };
    const reportRoomoteInferenceRetry = async (
      notice: FastAgentInferenceRetryNotice,
    ) => {
      diagnostics.recordRoomoteInferenceRetry();
      await reportInferenceRetry(notice);
    };

    const requireOpen = (messageId?: string) =>
      isInstructionClosed(getInstructionVersion(messageId))
        ? { success: false as const, error: 'This Fast turn is closed.' }
        : null;
    const throwIfTurnCancelled = () => {
      if (!signal?.aborted) return;
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error('This Fast turn was canceled.');
    };
    const requireLockOwnership = () => {
      try {
        throwIfTurnCancelled();
        return null;
      } catch (error) {
        return toolFailure(error);
      }
    };
    const mountNewlyConnectedCodeModeIntegrations = async (
      refreshedIntegrations: FastAgentIntegration[],
    ): Promise<void> => {
      if (
        !codeModeIntegrationsActiveForTurn ||
        !codeModeOpenCodeServerUrl ||
        !codeModeMcpCapabilityForTurn ||
        !codeModeDirectoryForTurn
      ) {
        console.warn(
          `[Fast Agent] Skipping mid-turn code-mode mount: active=${codeModeIntegrationsActiveForTurn} serverUrl=${codeModeOpenCodeServerUrl ? 'set' : 'null'} capability=${codeModeMcpCapabilityForTurn ? 'set' : 'null'} directory=${codeModeDirectoryForTurn ? 'set' : 'null'}.`,
        );
        return;
      }
      const serverUrl = codeModeOpenCodeServerUrl;
      const mcpCapability = codeModeMcpCapabilityForTurn;
      const directory = codeModeDirectoryForTurn;
      const serverNameIds = [
        ...codeModeServerNamesForTurn.keys(),
        ...refreshedIntegrations.map((integration) => integration.id),
      ].filter((id, index, ids) => ids.indexOf(id) === index);
      codeModeServerNamesForTurn =
        buildFastAgentCodeModeServerNames(serverNameIds);
      for (const integration of refreshedIntegrations) {
        if (codeModeMountedIntegrationIdsForTurn.has(integration.id)) {
          continue;
        }
        codeModeMountedIntegrationIdsForTurn.add(integration.id);
        try {
          const mounted = await mountFastAgentIntegrationOnCodeModeServer({
            serverUrl,
            directory,
            mcpCapability,
            integrationId: integration.id,
            serverName: codeModeServerNamesForTurn.get(integration.id),
          });
          if (mounted) {
            console.info(
              `[Fast Agent] Mounted integration ${integration.id} on the code-mode server mid-turn (server=${serverUrl} directory=${directory}).`,
            );
          } else {
            console.warn(
              `[Fast Agent] Code-mode server rejected the mid-turn mount of integration ${integration.id}; it becomes callable next turn.`,
            );
          }
        } catch (error) {
          console.warn(
            `[Fast Agent] Failed to mount integration ${integration.id} on the code-mode server mid-turn: ${formatErrorForLog(error)}`,
          );
        }
      }
    };
    const refreshIntegrationsAfterConnect = async (): Promise<void> => {
      clearFastAgentIntegrationToolCache();
      const refreshedIntegrations = await listFastAgentIntegrations(
        { userId, apiBaseUrl },
        adapter.resolveMcpServerConfigs,
      );
      availableIntegrations.splice(
        0,
        availableIntegrations.length,
        ...refreshedIntegrations,
      );
      onDemandIntegrations.splice(
        0,
        onDemandIntegrations.length,
        ...refreshedIntegrations.filter(
          (integration) => !isFastAgentNativeIntegration(integration.id),
        ),
      );
      const refreshedCatalog = await listNativeIntegrationsForFast({
        userId,
      }).catch(() => null);
      if (refreshedCatalog) {
        nativeIntegrationCatalog.splice(
          0,
          nativeIntegrationCatalog.length,
          ...refreshedCatalog,
        );
      }
      await mountNewlyConnectedCodeModeIntegrations(refreshedIntegrations);
    };
    const captureAutomationLaunchToolResult = (
      call: FastAgentMcpToolCall,
      result: unknown,
    ): void => {
      if (
        !automationLaunchGateRequired ||
        automationLaunchGateState !== 'pending'
      ) {
        return;
      }

      const sanitize = (value: unknown, depth = 0): unknown => {
        if (typeof value === 'string') return redactSecrets(value);
        if (Array.isArray(value)) {
          return depth >= 6
            ? '[truncated]'
            : value.slice(0, 80).map((item) => sanitize(item, depth + 1));
        }
        if (!value || typeof value !== 'object') return value;
        if (depth >= 6) return '[truncated]';
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .slice(0, 80)
            .map(([key, item]) => [
              key,
              /(?:token|secret|password|passwd|api.?key|authorization|cookie)/iu.test(
                key,
              )
                ? '[redacted]'
                : sanitize(item, depth + 1),
            ]),
        );
      };

      let output: string;
      try {
        output = JSON.stringify(sanitize(result)) ?? String(result);
      } catch {
        output = String(result);
      }
      const maxEntryBytes = 4_000;
      const maxTotalBytes = 20_000;
      if (Buffer.byteLength(output, 'utf8') > maxEntryBytes) {
        output = `${Buffer.from(output, 'utf8')
          .subarray(0, maxEntryBytes - 32)
          .toString('utf8')}…[truncated]`;
      }
      const entry: FastAgentAutomationToolResult = {
        integrationId: call.integrationId,
        toolName: call.toolName,
        result: output,
      };
      const entryBytes = Buffer.byteLength(output, 'utf8');
      while (
        automationLaunchToolResults.length >= 12 ||
        automationLaunchToolResultBytes + entryBytes > maxTotalBytes
      ) {
        const removed = automationLaunchToolResults.shift();
        if (!removed) break;
        automationLaunchToolResultBytes -= Buffer.byteLength(
          removed.result,
          'utf8',
        );
      }
      automationLaunchToolResults.push(entry);
      automationLaunchToolResultBytes += entryBytes;
    };
    const evaluateAutomationLaunchGate = async (
      findingsReport: string,
      instructionVersion = currentInstructionVersion,
    ): Promise<'continue' | 'stop'> => {
      if (!automationLaunchGateRequired) return 'continue';
      if (automationLaunchGateState === 'stopped') return 'stop';
      if (automationLaunchGateState === 'continued') return 'continue';

      let decision: 'continue' | 'stop' = 'continue';
      try {
        decision =
          (
            await adapter.evaluateAutomationLaunchCriteria?.({
              findingsReport: findingsReport.slice(0, 12_000),
              rawToolResults: [...automationLaunchToolResults],
            })
          )?.decision ?? 'continue';
      } catch (error) {
        console.warn(
          `[Fast Agent] Automation launch evaluation failed open: ${formatErrorForLog(error)}`,
        );
      }

      if (decision === 'stop') {
        automationLaunchGateState = 'stopped';
        automationLaunchGateStopped = true;
        closedInstructionVersions.add(instructionVersion);
        return 'stop';
      }

      try {
        const updatedConversation = await adapter.prepareAutomationLaunch?.();
        if (updatedConversation) conversation = updatedConversation;
      } catch (error) {
        if (automationLaunchRootRequired) {
          console.warn(
            `[Fast Agent] Required automation destination root creation failed; aborting the run: ${formatErrorForLog(error)}`,
          );
          throw error;
        }
        console.warn(
          `[Fast Agent] Deferred automation destination setup failed; continuing with the existing route: ${formatErrorForLog(error)}`,
        );
      }
      automationLaunchGateState = 'continued';
      return 'continue';
    };
    const executeMcpTool = async (
      call: FastAgentMcpToolCall,
    ): Promise<unknown> => {
      activeToolExecutions += 1;
      let canonicalToolEvent:
        | Awaited<ReturnType<typeof beginCanonicalToolEvent>>
        | undefined;
      try {
        const closedError = requireOpen();
        if (closedError) return closedError;
        const ownershipError = requireLockOwnership();
        if (ownershipError) return ownershipError;
        nativeToolInvoked = true;
        turnProgressMarker += 1;
        noteActiveModelProgress();

        if (platformEventHandling === 'present_only') {
          return {
            success: false,
            error:
              'This platform event may only be presented to the user with a closeout.',
          };
        }

        if (
          automationLaunchGateRequired &&
          automationLaunchGateState !== 'continued' &&
          call.integrationId === ROOMOTE_MCP_ID &&
          call.toolName === CHAT_MESSAGE_SEND_TOOL_NAME
        ) {
          return {
            success: false,
            error:
              'Call evaluate_automation_launch_criteria before sending a chat message.',
          };
        }

        const unknownArgumentsError = describeUnknownIntegrationArguments(
          call,
          call.args,
          availableIntegrations
            .find((integration) => integration.id === call.integrationId)
            ?.tools.find((tool) => tool.name === call.toolName)?.inputSchema,
        );
        if (unknownArgumentsError) {
          return { success: false, error: unknownArgumentsError };
        }

        const chatLookupProvider =
          call.integrationId === ROOMOTE_MCP_ID &&
          (call.toolName === CHAT_CHANNEL_MESSAGES_TOOL.name ||
            call.toolName === CHAT_MESSAGE_CONTEXT_TOOL.name)
            ? resolveFastAgentChatLookupProvider(call.args, conversation)
            : undefined;
        const integrationArguments =
          call.integrationId === ROOMOTE_MCP_ID &&
          call.toolName === CHAT_CHANNEL_MESSAGES_TOOL.name &&
          chatLookupProvider === 'slack' &&
          (typeof call.args.oldest !== 'string' ||
            call.args.oldest.trim().length === 0)
            ? {
                ...call.args,
                oldest: getFastAgentDefaultSlackHistoryOldest(
                  typeof call.args.latest === 'string'
                    ? call.args.latest
                    : undefined,
                ),
              }
            : call.args;
        const currentChatChannel = isFastAgentCommunicationConversation(
          conversation,
        )
          ? conversation.surface === 'slack'
            ? conversation.replyTarget.channelId
            : (conversation.replyTarget.threadId ??
              conversation.replyTarget.channelId)
          : undefined;
        const chatLookupArguments =
          chatLookupProvider &&
          chatLookupProvider === conversation.surface &&
          currentChatChannel &&
          (typeof integrationArguments.channel !== 'string' ||
            integrationArguments.channel.trim().length === 0) &&
          (call.toolName !== CHAT_MESSAGE_CONTEXT_TOOL.name ||
            typeof integrationArguments.messageLink !== 'string' ||
            integrationArguments.messageLink.trim().length === 0)
            ? { ...integrationArguments, channel: currentChatChannel }
            : integrationArguments;
        const chatScopedIntegrationArguments = chatLookupProvider
          ? { ...chatLookupArguments, provider: chatLookupProvider }
          : chatLookupArguments;
        const actorScopedIntegrationArguments =
          call.integrationId === ROOMOTE_MCP_ID &&
          conversation.surface === 'slack'
            ? call.toolName === CHAT_DESTINATIONS_TOOL.name &&
              call.args.provider === 'slack' &&
              call.args.kind !== 'self'
              ? {
                  ...chatScopedIntegrationArguments,
                  workspaceId:
                    typeof call.args.workspaceId === 'string' &&
                    call.args.workspaceId.trim()
                      ? call.args.workspaceId
                      : conversation.workspaceId,
                }
              : call.toolName === CHAT_REACTION_EMOJI_TOOL_NAME
                ? {
                    name: call.args.name,
                    provider: 'slack',
                    slackTeamId: conversation.workspaceId,
                    channel: conversation.replyTarget.channelId,
                    messageId: currentMessageId ?? conversation.conversationId,
                  }
                : chatScopedIntegrationArguments
            : chatScopedIntegrationArguments;
        const sendsChatReaction =
          call.integrationId === ROOMOTE_MCP_ID &&
          call.toolName === CHAT_REACTION_EMOJI_TOOL_NAME;
        throwIfTurnCancelled();
        canonicalToolEvent = await beginCanonicalToolEvent({
          title: call.toolName,
          args: actorScopedIntegrationArguments,
          mcpServerName: call.integrationId,
          mcpToolName: call.toolName,
        });
        const result = await callFastAgentIntegration(
          {
            userId,
            apiBaseUrl,
            sessionId: session.id,
            privacy: currentSessionPrivacy,
            privateOwnerUserId: currentPrivateOwnerUserId,
            privateSessionsExperimentEnabled,
            humanTurn:
              !platformEvent ||
              (platformEventKind === 'automation' &&
                serviceCredentialPlatformActorUserId === userId),
          },
          availableIntegrations,
          {
            integrationId: call.integrationId,
            toolName: call.toolName,
            args: actorScopedIntegrationArguments,
          },
        );
        if (sendsChatReaction) {
          if (!isSuccessfulChatReactionResult(result)) {
            const failure = {
              success: false as const,
              error:
                result &&
                typeof result === 'object' &&
                typeof (result as { error?: unknown }).error === 'string'
                  ? (result as { error: string }).error
                  : 'Slack did not confirm the emoji reaction.',
            };
            await finishCanonicalToolEvent(canonicalToolEvent, failure);
            return failure;
          }
          const name =
            typeof call.args.name === 'string'
              ? call.args.name.trim().replace(/^:+|:+$/g, '')
              : '';
          await recordChatReaction(
            name,
            'ack',
            currentMessageId ?? conversation.conversationId,
          );
        }
        const response = { success: true, result };
        captureAutomationLaunchToolResult(call, response);
        await finishCanonicalToolEvent(canonicalToolEvent, response);
        return response;
      } catch (error) {
        const failure = toolFailure(error);
        captureAutomationLaunchToolResult(call, failure);
        if (canonicalToolEvent) {
          await finishCanonicalToolEvent(canonicalToolEvent, failure);
        }
        return failure;
      } finally {
        activeToolExecutions -= 1;
        schedulePendingHumanSteerDrain();
      }
    };

    const onDemandIntegrations = availableIntegrations.filter(
      (integration) => !isFastAgentNativeIntegration(integration.id),
    );
    const nativeIntegrationError = (integrationId: string) => ({
      success: false as const,
      error: `The "${integrationId}" server is mounted natively; call its tools directly by their ${integrationId}_ prefixed names.`,
    });
    const describeIntegrationTools = async (
      args: z.infer<typeof findIntegrationToolsArgsSchema>,
    ) => {
      if (
        args.integrationId &&
        isFastAgentNativeIntegration(args.integrationId)
      ) {
        return nativeIntegrationError(args.integrationId);
      }
      const found = findFastAgentIntegrationTools(onDemandIntegrations, args);
      const normalizedQuery = args.query?.trim().toLowerCase();
      const catalogIntegrations = nativeIntegrationCatalog.filter(
        (integration) => {
          if (args.integrationId) return integration.id === args.integrationId;
          if (!normalizedQuery || args.toolName) return !args.toolName;
          const searchable =
            `${integration.id} ${integration.name} ${integration.description}`.toLowerCase();
          return normalizedQuery
            .split(/\s+/u)
            .every((term) => searchable.includes(term));
        },
      );
      if (found.unknownIntegration && catalogIntegrations.length === 0) {
        return {
          success: false as const,
          error: `No on-demand deployment MCP server with id "${args.integrationId}" is available in this conversation.`,
        };
      }
      const disconnectedCatalogMatch = catalogIntegrations.some(
        (integration) => integration.status !== 'connected',
      );
      const emptyReason =
        found.tools.length === 0
          ? disconnectedCatalogMatch
            ? 'integration_not_connected'
            : found.availableToolCount > 0
              ? 'no_filter_match'
              : 'no_exposed_tools'
          : undefined;
      if (found.tools.length === 0) {
        console.warn(
          formatSingleLineLog(
            '[Fast Agent] On-demand integration lookup returned no tools.',
            {
              workspaceId: conversation.workspaceId,
              conversationId: conversation.conversationId,
              messageId: currentMessageId,
              integrationId: args.integrationId,
              toolName: args.toolName,
              queryTermCount: args.query?.trim().split(/\s+/u).length ?? 0,
              availableIntegrationCount: onDemandIntegrations.length,
              availableToolCount: found.availableToolCount,
              emptyReason,
            },
          ),
        );
      }
      return {
        success: true as const,
        ...(catalogIntegrations.length > 0
          ? { integrations: catalogIntegrations }
          : {}),
        tools: found.tools,
        availableToolCount: found.availableToolCount,
        ...(emptyReason ? { emptyReason } : {}),
        ...(found.truncated
          ? { guidance: INTEGRATION_TOOL_LOOKUP_TRUNCATED_GUIDANCE }
          : emptyReason === 'no_filter_match'
            ? { guidance: INTEGRATION_TOOL_LOOKUP_NO_MATCH_GUIDANCE }
            : emptyReason === 'no_exposed_tools'
              ? { guidance: INTEGRATION_TOOL_LOOKUP_NO_EXPOSED_TOOLS_GUIDANCE }
              : emptyReason === 'integration_not_connected'
                ? {
                    guidance:
                      'This built-in integration is known but not connected. Discovery is read-only; call connect_integration with its exact catalog id only when the human asked to connect it.',
                  }
                : {}),
      };
    };
    const executeSubagentNativeTool = async (
      call: FastAgentNativeToolCall,
    ): Promise<unknown> => {
      try {
        if (call.name === FAST_AGENT_NATIVE_TOOL_NAMES.findIntegrationTools) {
          return await describeIntegrationTools(
            findIntegrationToolsArgsSchema.parse(call.args),
          );
        }
        if (call.name === FAST_AGENT_NATIVE_TOOL_NAMES.callIntegrationTool) {
          const args = callIntegrationToolArgsSchema.parse(call.args);
          if (isFastAgentNativeIntegration(args.integrationId)) {
            return nativeIntegrationError(args.integrationId);
          }
          return await executeMcpTool({
            integrationId: args.integrationId,
            toolName: args.toolName,
            args: args.args ?? {},
          });
        }
      } catch (error) {
        return toolFailure(error);
      }
      return {
        success: false,
        error: 'That tool is reserved for the Fast parent agent.',
      };
    };
    const executeNativeToolInner = async (
      call: FastAgentNativeToolCall,
      fastEventId?: string,
    ): Promise<unknown> => {
      const recordToolFinished = diagnostics.recordNativeToolStarted(call.name);
      const instructionVersion = getInstructionVersion(call.messageId);

      try {
        const closedError = requireOpen(call.messageId);
        if (closedError) return closedError;
        const ownershipError = requireLockOwnership();
        if (ownershipError) return ownershipError;
        nativeToolInvoked = true;
        turnProgressMarker += 1;
        noteActiveModelProgress();

        if (
          platformEventHandling === 'present_only' &&
          call.name !== FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReply
        ) {
          return {
            success: false,
            error:
              'This platform event may only be presented to the user with a closeout.',
          };
        }
        switch (call.name) {
          case FAST_AGENT_NATIVE_TOOL_NAMES.connectIntegration: {
            if (platformEvent) {
              return {
                success: false,
                error:
                  'A human must request integration setup before it can start.',
              };
            }
            const args = connectIntegrationArgsSchema.parse(call.args);
            const canonicalSession = await getSessionForFastConversation(
              db,
              session.id,
            );
            if (!canonicalSession) {
              return {
                success: false,
                error: 'This Fast conversation is not attached to a session.',
              };
            }
            const result = await connectIntegrationForFast({
              userId,
              sessionId: canonicalSession.id,
              integrationId: args.integrationId,
            });
            if (result.status === 'connected') {
              await refreshIntegrationsAfterConnect();
            }
            return {
              success:
                result.status !== 'permission_denied' &&
                result.status !== 'unavailable',
              ...result,
              ...(result.status === 'connected' &&
              codeModeIntegrationsActiveForTurn
                ? {
                    note: 'Connected. Its tools become available through the execute runner, discovered with tools.$codemode.search; call them as tools.<server>.<tool>(input), using bracket notation for either segment like tools["my-server"]["my-tool"](input) when a name is not a plain identifier; if probes still show them missing, they are usable from a follow-up turn.',
                  }
                : {}),
            };
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.addRemoteMcp: {
            if (platformEvent) {
              return {
                success: false,
                error:
                  'A member must request this connection in a human-authored turn.',
              };
            }
            const args = addRemoteMcpArgsSchema.parse(call.args);
            const canonicalSession = await getSessionForFastConversation(
              db,
              session.id,
            );
            if (!canonicalSession) {
              return {
                success: false,
                error: 'This Fast conversation is not attached to a session.',
              };
            }
            const result = await addRemoteCustomMcpForFast({
              userId,
              sessionId: canonicalSession.id,
              ...args,
            });
            if (result.status === 'connected') {
              await refreshIntegrationsAfterConnect();
            }
            return {
              success: true,
              ...result,
              ...(codeModeIntegrationsActiveForTurn
                ? {
                    note: 'Connected. Its tools become available through the execute runner, discovered with tools.$codemode.search; call them as tools.<server>.<tool>(input), using bracket notation for either segment like tools["my-server"]["my-tool"](input) when a name is not a plain identifier; if probes still show them missing, they are usable from a follow-up turn.',
                  }
                : {}),
            };
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReply: {
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Gather the evidence needed for the saved launch criteria and call evaluate_automation_launch_criteria before sending a reply.',
              };
            }
            const args = chatReplyArgsSchema.parse(call.args);
            if (automationReply && args.message === undefined) {
              return {
                success: false,
                error:
                  'Automation replies require an explicit message containing only the finished announcement, result, or clarification. Call send_chat_reply again with message; omit progress narration and tool activity.',
              };
            }
            if (args.message === undefined) await waitForSettledReplyText();
            const message = (
              args.message ?? replyTextTracker.unconsumedText()
            ).trim();
            if (!message) {
              return { success: false, error: FAST_AGENT_EMPTY_REPLY_ERROR };
            }
            if (
              args.suggestions?.length &&
              (args.purpose !== 'closeout' ||
                !platformEvent ||
                (platformEventKind !== 'automation' && !automationReport) ||
                !['slack', 'discord', 'teams', 'telegram'].includes(
                  conversation.surface,
                ))
            ) {
              return {
                success: false,
                error:
                  'Launchable suggestions are available only on chat automation closeouts.',
              };
            }
            const validSuggestionEnvironmentIds = new Set([
              ALL_REPOSITORIES,
              FAST_EXECUTION,
              NO_REPOSITORIES,
              ...availableEnvironments.map((environment) => environment.id),
            ]);
            if (
              args.suggestions?.some(
                (suggestion) =>
                  suggestion.environmentId &&
                  !validSuggestionEnvironmentIds.has(suggestion.environmentId),
              )
            ) {
              return {
                success: false,
                error:
                  'A suggested task selected an environment that was not found.',
              };
            }
            if (
              platformEventHandling === 'present_only' &&
              args.purpose !== 'closeout'
            ) {
              return {
                success: false,
                error: 'This platform event must be presented with a closeout.',
              };
            }
            if (
              platformEvent &&
              conversation.surface !== 'web' &&
              args.purpose !== 'closeout' &&
              args.purpose !== 'clarification'
            ) {
              return {
                success: false,
                error:
                  'Platform events may post only a closeout or clarification.',
              };
            }
            const requestedImageArtifactIds = args.imageArtifactIds ?? [];
            const requestedVideoArtifactIds = args.videoArtifactIds ?? [];
            const signatureImageArtifactIds =
              requestedImageArtifactIds.length > 0
                ? requestedImageArtifactIds
                : defaultImageArtifactIds;
            const signature = JSON.stringify([
              args.purpose,
              message,
              signatureImageArtifactIds,
              requestedVideoArtifactIds,
              args.suggestions ?? [],
              args.charts ?? defaultCharts,
            ]);
            if (completedChatReplySignatures.has(signature)) {
              replyTextTracker.consumeUnconsumed();
              dropStreamedReply();
              await surfaceReplyStream.abort();
              return {
                success: true,
                delivered: true,
                duplicate: true,
                closed: isInstructionClosed(instructionVersion),
              };
            }
            throwIfTurnCancelled();
            replyTextTracker.consumeUnconsumed();
            const streamedEvent = await takeStreamedReplyEvent();
            await postReply(
              {
                purpose: args.purpose,
                message,
                ...(requestedImageArtifactIds.length
                  ? { imageArtifactIds: requestedImageArtifactIds }
                  : {}),
                ...(requestedVideoArtifactIds.length
                  ? { videoArtifactIds: requestedVideoArtifactIds }
                  : {}),
                ...(args.suggestions?.length
                  ? { suggestions: args.suggestions }
                  : {}),
                ...(args.charts?.length ? { charts: args.charts } : {}),
              },
              false,
              undefined,
              instructionVersion,
              streamedEvent,
            );
            completedChatReplySignatures.add(signature);
            return {
              success: true,
              delivered: true,
              closed: isInstructionClosed(instructionVersion),
            };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.sendChatReaction: {
            const args = chatReactionArgsSchema.parse(call.args);
            return postChatReaction(
              args.name,
              args.purpose,
              instructionVersion,
            );
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.createArtifact: {
            if (!adapter.createArtifact) {
              return {
                success: false,
                error: 'Artifact creation is unavailable for this session.',
              };
            }
            const args = createArtifactArgsSchema.parse(call.args);
            const signature = createHash('sha256')
              .update(`${args.path}\0${args.content}`)
              .digest('hex');
            if (completedTaskActions.has(`artifact:${signature}`)) {
              return {
                success: false,
                error: 'The same artifact was already created in this turn.',
              };
            }
            const extension = args.path.split('.').pop()?.toLowerCase();
            const inferredContentType =
              extension === 'md'
                ? 'text/markdown'
                : extension === 'html' || extension === 'htm'
                  ? 'text/html'
                  : extension === 'json'
                    ? 'application/json'
                    : extension === 'csv'
                      ? 'text/csv'
                      : extension === 'svg'
                        ? 'image/svg+xml'
                        : 'text/plain';
            completedTaskActions.add(`artifact:${signature}`);
            try {
              const artifact = await adapter.createArtifact({
                ...args,
                contentType: args.contentType ?? inferredContentType,
              });
              return {
                success: true,
                artifact,
                guidance:
                  'The artifact viewUrl opens in its session; standaloneViewUrl opens the document, image, or file on its own page with a direct shareable link. Share whichever returned URL fits the context, unchanged, instead of constructing an artifact URL.',
              };
            } catch (error) {
              completedTaskActions.delete(`artifact:${signature}`);
              return toolFailure(error);
            }
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.reportPlatformIssue: {
            if (!fastEventId) {
              return {
                success: false,
                error:
                  'This platform issue report has no session event context.',
              };
            }
            const report = platformIssueReportSchema.parse(call.args);
            return await createFastSessionPlatformIssueReport({
              fastConversationId: session.id,
              fastEventId,
              report,
              userId,
            });
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.ensureEnvironment: {
            const args = ensureEnvironmentArgsSchema.parse(call.args);
            const recipeAdapter = requireRecipeControlAdapter(args.type);
            const request = { packages: args.packages };

            if (args.action === 'preview') {
              const preview = previewEnsureEnvironment({
                adapter: recipeAdapter,
                request,
                name: args.name,
                purpose: args.purpose,
                environments: availableEnvironments,
              });
              if (preview.status === 'name_unavailable') {
                return {
                  success: false,
                  error: `The name "${preview.name}" is unavailable because it belongs to an incompatible environment. Keep the same requested package set, choose another meaningful qualifier instead of appending a hash, and preview again. Do not launch or verify the incompatible environment.`,
                };
              }
              return { success: true, ...preview };
            }

            if (!currentUser.isAdmin) {
              return {
                success: false,
                error:
                  'Environment creation requires a deployment administrator. Describe the exact proposal so an administrator can approve it; read-only preview and reuse checks do not require admin.',
              };
            }

            if (!args.proposalFingerprint) {
              return {
                success: false,
                error:
                  'create requires the exact proposalFingerprint returned by a matching preview call.',
              };
            }

            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before creating an environment or starting delegated work.',
              };
            }

            try {
              await adapter.assertTaskLaunch?.();
            } catch (error) {
              return toolFailure(error);
            }

            const candidate = await createEnvironmentRecipeCandidate({
              adapter: recipeAdapter,
              request,
              name: args.name,
              purpose: args.purpose,
              proposalFingerprint: args.proposalFingerprint,
              createdByUserId: userId,
            });

            if (!candidate.success) {
              return candidate;
            }

            const recipe: EnvironmentRecipe = {
              type: recipeAdapter.type,
              schema_version: recipeAdapter.schemaVersion,
              request: recipeAdapter.normalizeRequest(request),
              request_fingerprint: recipeAdapter.computeRequestFingerprint(
                recipeAdapter.normalizeRequest(request),
              ),
            };

            const prompt = buildEnvironmentVerificationPrompt({
              environmentId: candidate.environmentId,
              environmentName: candidate.name,
              recipeVerificationInstructions:
                recipeAdapter.buildVerificationInstructions(recipe),
            });

            let launchResult:
              | (Awaited<ReturnType<typeof adapter.launchTask>> & {
                  alreadyActive?: boolean;
                })
              | null = null;
            try {
              launchResult = await launchEnvironmentRecipeVerification({
                environmentId: candidate.environmentId,
                withLock: withEnvironmentVerificationRetryLock,
                findActiveTaskId: getActiveRecipeVerificationTaskId,
                launch: () =>
                  adapter.launchTask({
                    prompt,
                    environmentId: candidate.environmentId,
                    verifiesEnvironmentId: candidate.environmentId,
                    model: null,
                    reasoningEffort: null,
                    parentSessionId: session.id,
                    launchIdempotencyKey: `fast:ensure-environment:${candidate.environmentId}:${randomUUID()}`,
                    postKickoff: async () => {},
                  }),
              });
            } catch (error) {
              return {
                success: false,
                error: `The environment candidate "${candidate.name}" was created but the verification task could not be queued (${error instanceof Error ? error.message : String(error)}). A repeated identical create will resume it.`,
              };
            }

            if (!launchResult.success) {
              return {
                success: false,
                error: `The environment candidate "${candidate.name}" was created but the verification task could not be queued (${launchResult.error}). A repeated identical create will resume it.`,
              };
            }

            currentTasks.set(launchResult.taskId, {
              taskId: launchResult.taskId,
            });

            return {
              success: true,
              environmentId: candidate.environmentId,
              name: candidate.name,
              created: candidate.created,
              verificationTaskId: launchResult.taskId,
              message: candidate.created
                ? `Environment "${candidate.name}" created and its verification task started. When it reports success, launch the analysis without asking the user to restart.`
                : launchResult.alreadyActive
                  ? `Environment "${candidate.name}" already has a verification task in progress.`
                  : `Environment "${candidate.name}" was reused and its verification task resubmitted.`,
            };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.showWidget: {
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before showing a widget.',
              };
            }
            const args = showWidgetArgsSchema.parse(call.args);
            const result = await prepareShowWidget(args);
            if (!result.success) {
              return result;
            }

            if (
              stringifyFastAgentToolOutput(result).length >
              ACP_UI_TOOL_OUTPUT_MAX_CHARS
            ) {
              return {
                success: false,
                error: `The sanitized widget exceeds the Fast transcript limit of ${ACP_UI_TOOL_OUTPUT_MAX_CHARS} characters.`,
              };
            }

            if (isFastAgentCommunicationConversation(conversation)) {
              const widgetLink = `[View widget](${buildFastSessionUrl(conversation.surface, session.id)})`;
              const message = result.textFallback
                ? `${result.textFallback}\n\n${widgetLink}`
                : widgetLink;
              const signature = JSON.stringify(['progress', message, []]);
              if (!completedChatReplySignatures.has(signature)) {
                throwIfTurnCancelled();
                await postReply({
                  purpose: 'progress',
                  message,
                });
                completedChatReplySignatures.add(signature);
              }
            } else if (conversation.surface === 'web') {
              visibleUpdatePosted = true;
            }

            return result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.launchTask: {
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before launching delegated work.',
              };
            }
            const args = launchTaskArgsSchema.parse(call.args);
            const validEnvironmentIds = new Set([
              ALL_REPOSITORIES,
              NO_REPOSITORIES,
              ...availableEnvironments.map((environment) => environment.id),
            ]);
            if (
              args.environmentId &&
              !validEnvironmentIds.has(args.environmentId)
            ) {
              return {
                success: false,
                error: 'The selected environment was not found.',
              };
            }
            if (args.mode === 'environment_verification') {
              return {
                success: false,
                error:
                  'Environment verification cannot be started directly. Use ensure_environment to preview and create the recipe environment; creation starts verification automatically.',
              };
            }
            if (args.mode === 'environment_setup') {
              if (!currentUser.isAdmin) {
                return {
                  success: false,
                  error:
                    'Only deployment administrators can start environment setup.',
                };
              }
              if (args.environmentId !== NO_REPOSITORIES) {
                return {
                  success: false,
                  error:
                    'Repository-free environment setup must use the Blank slate target.',
                };
              }
            }
            const launchTarget = availableEnvironments.find(
              (environment) => environment.id === args.environmentId,
            );
            if (launchTarget) {
              if (isRecipeEnvironmentBlockedFromLaunch(launchTarget)) {
                return {
                  success: false,
                  error:
                    'This recipe environment is not verified yet and cannot run normal work. Use ensure_environment or wait for its verification to succeed.',
                };
              }
            }
            if (
              args.model &&
              !taskModelOptions.models.some((model) => model.id === args.model)
            ) {
              return {
                success: false,
                error: `Model "${args.model}" is not enabled for new tasks. Choose an exact ID from Available Delegated Task Models.`,
              };
            }
            const launchModel = await resolveFastAgentLaunchModel({
              claimedModel: args.model,
              claimedReasoningEffort: args.reasoningEffort,
              work: args.prompt,
              userMessages: collectUserMessageTexts(),
              dialogue: modelAuthorizationDialogue,
              models: taskModelOptions.models,
              codingModelRoutingRules: taskModelOptions.codingModelRoutingRules,
              defaultModelId: taskModelOptions.defaultModelId,
              userId,
            });
            const selectedModel = launchModel.model;
            const selectedReasoningEffort = launchModel.reasoningEffort;
            const reasoningModelId =
              selectedModel ?? taskModelOptions.defaultModelId;
            if (
              selectedReasoningEffort &&
              reasoningModelId &&
              taskModelOptions.models.find(
                (model) => model.id === reasoningModelId,
              )?.metadata?.supportsReasoning === false
            ) {
              return {
                success: false,
                error: `Model "${reasoningModelId}" does not support configurable reasoning effort.`,
              };
            }
            try {
              await adapter.assertTaskLaunch?.();
            } catch (error) {
              return toolFailure(error);
            }
            const signature = `launch_task:${JSON.stringify([
              args.prompt,
              args.environmentId ?? null,
              selectedModel,
              selectedReasoningEffort,
              args.includeAttachments,
              args.mode,
            ])}`;
            if (completedTaskActions.has(signature)) {
              return {
                success: false,
                error: 'The same task was already launched in this turn.',
              };
            }
            completedTaskActions.add(signature);
            let preparedTaskLink:
              | {
                  taskId: string;
                  taskUrl?: string;
                  taskLinkRendered?: boolean;
                }
              | undefined;
            const postTaskLink = async (task: {
              taskId: string;
              taskUrl?: string;
              taskLinkRendered?: boolean;
            }) => {
              let linkedSession: Awaited<ReturnType<typeof getSessionForTask>> =
                null;
              try {
                linkedSession = await getSessionForTask(db, task.taskId);
              } catch (error) {
                console.warn(
                  `[sessions] Failed to resolve Session task link: ${formatErrorForLog(error)}`,
                );
              }
              const destinationUrl = linkedSession
                ? buildSelectedTaskSessionUrl({
                    taskUrl:
                      task.taskUrl ?? `${Env.R_APP_URL}/task/${task.taskId}`,
                    sessionId: linkedSession.id,
                    taskId: task.taskId,
                  })
                : task.taskUrl;
              if (!destinationUrl || task.taskLinkRendered) return;
              throwIfTurnCancelled();
              try {
                await postReply(
                  {
                    purpose: 'progress',
                    message: `[Started coding task](${destinationUrl})`,
                    taskNavigation: true,
                  },
                  true,
                );
              } catch (error) {
                console.warn(
                  `[Fast Agent] Failed to post task link after launch: ${formatErrorForLog(error)}`,
                );
              }
            };
            throwIfTurnCancelled();
            const prompt = args.includeAttachments
              ? appendAttachmentTextsToPromptText({
                  text: args.prompt,
                  attachmentTexts,
                })
              : args.prompt;
            let result: Awaited<ReturnType<typeof adapter.launchTask>>;
            try {
              result = await adapter.launchTask({
                prompt,
                ...(args.includeAttachments && images.length > 0
                  ? { images }
                  : {}),
                environmentId: args.environmentId ?? null,
                ...(args.mode === 'environment_setup'
                  ? { preparesEnvironment: true }
                  : {}),
                model: selectedModel,
                reasoningEffort: selectedReasoningEffort,
                parentSessionId: session.id,
                launchIdempotencyKey: `fast:${session.id}:${turnId}:${createHash(
                  'sha256',
                )
                  .update(signature)
                  .digest('hex')
                  .slice(0, 32)}`,
                postKickoff: async (task) => {
                  preparedTaskLink = task;
                },
              });
            } catch (error) {
              completedTaskActions.delete(signature);
              throw error;
            }
            if (!result.success) {
              completedTaskActions.delete(signature);
            }
            if (result.success) {
              automationWorkDelegated = true;
              currentTasks.set(result.taskId, { taskId: result.taskId });
              if (substantiveHumanInput) {
                try {
                  await ensureOwnTaskFollowThroughWakeup({
                    conversationId: session.id,
                    userId,
                  });
                } catch (error) {
                  console.warn(
                    `[Fast Agent] Failed to schedule own-task follow-through after launch: ${formatErrorForLog(error)}`,
                  );
                }
              }
              if (result.kickoffDelivered) {
                visibleUpdatePosted = true;
              }
              if (!result.kickoffDelivered) {
                await postTaskLink(preparedTaskLink ?? result);
              }
            }
            return launchModel.modelNote
              ? { ...result, modelNote: launchModel.modelNote }
              : result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.reviewPullRequest: {
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before starting a pull request review.',
              };
            }
            const args = reviewPullRequestArgsSchema.parse(call.args);
            const conversationTarget =
              getConversationPullRequestTarget(conversation);
            const repository =
              args.repository ?? conversationTarget?.repository;
            const pullRequestNumber =
              args.pullRequestNumber ?? conversationTarget?.pullRequestNumber;
            if (!repository || !pullRequestNumber) {
              return {
                success: false,
                error:
                  'Name the repository (owner/name) and pull request number to review.',
              };
            }
            if (
              args.model &&
              !taskModelOptions.models.some((model) => model.id === args.model)
            ) {
              return {
                success: false,
                error: `Model "${args.model}" is not enabled for new tasks. Choose an exact ID from Available Delegated Task Models.`,
              };
            }
            const reviewModel = await resolveFastAgentLaunchModel({
              claimedModel: args.model,
              claimedReasoningEffort: args.reasoningEffort,
              work: `Review pull request ${repository}#${pullRequestNumber}`,
              userMessages: collectUserMessageTexts(),
              dialogue: modelAuthorizationDialogue,
              models: taskModelOptions.models,
              codingModelRoutingRules: [],
              defaultModelId:
                taskModelOptions.codeReviewModelId ??
                taskModelOptions.defaultModelId,
              userId,
            });
            const signature = `review_pull_request:${repository}#${pullRequestNumber}`;
            if (completedTaskActions.has(signature)) {
              return {
                success: false,
                error:
                  'A review of that pull request was already started in this turn.',
              };
            }
            completedTaskActions.add(signature);
            throwIfTurnCancelled();
            let result: Awaited<ReturnType<typeof launchFastAgentPrReview>>;
            try {
              result = await launchFastAgentPrReview(
                { userId, apiBaseUrl },
                {
                  repository,
                  pullRequestNumber,
                  fastConversationId: session.id,
                  model: reviewModel.model ?? undefined,
                  reasoningEffort: reviewModel.reasoningEffort ?? undefined,
                },
              );
            } catch (error) {
              completedTaskActions.delete(signature);
              throw error;
            }
            if (!result.success) {
              completedTaskActions.delete(signature);
              return result;
            }
            if (result.alreadyRunning) {
              return {
                ...result,
                guidance:
                  'A review of that pull request is already running; its results will post on the pull request itself, not back into this conversation. Tell the user that and link the pull request.',
              };
            }
            if (result.taskId) {
              currentTasks.set(result.taskId, { taskId: result.taskId });
            }
            const kickoffMessage = [
              args.kickoffMessage,
              result.taskUrl && !args.kickoffMessage.includes(result.taskUrl)
                ? `[Open in Roomote](${result.taskUrl})`
                : undefined,
            ]
              .filter((part): part is string => Boolean(part))
              .join('\n\n');
            throwIfTurnCancelled();
            await postReply(
              { purpose: 'progress', message: kickoffMessage, kickoff: true },
              true,
            );
            visibleUpdatePosted = true;
            return reviewModel.modelNote
              ? { ...result, modelNote: reviewModel.modelNote }
              : result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.sendTaskMessage: {
            const parsed = taskMessageArgsSchema.safeParse(call.args);
            if (!parsed.success) {
              return {
                success: false,
                error: parsed.error.message,
                delivery: 'not_accepted',
              };
            }
            const args = parsed.data;
            const target = selectActiveTaskId(args.taskId, currentTasks);
            if (!target.taskId) {
              return {
                success: false,
                error: target.error,
                delivery: 'not_accepted',
              };
            }
            const taskId = target.taskId;
            throwIfTurnCancelled();
            const message = args.includeAttachments
              ? appendAttachmentTextsToPromptText({
                  text: args.message,
                  attachmentTexts,
                })
              : args.message;
            return await taskMessageGuard.send(taskId, args, () =>
              sendFastAgentTaskMessage(
                { userId, apiBaseUrl },
                {
                  taskId,
                  message,
                  ...(args.includeAttachments && images.length > 0
                    ? { images }
                    : {}),
                },
              ),
            );
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.cancelTask: {
            const args = taskIdArgsSchema.parse(call.args);
            const target = selectActiveTaskId(args.taskId, currentTasks);
            if (!target.taskId) return { success: false, error: target.error };
            const targetTask = currentTasks.get(target.taskId);
            if (
              targetTask?.status !== undefined &&
              !(activeRunStatuses as readonly RunStatus[]).includes(
                targetTask.status,
              )
            ) {
              return {
                success: false,
                error: `Task ${target.taskId} is not active in this conversation.`,
              };
            }
            const signature = `cancel_task:${target.taskId}`;
            if (completedTaskActions.has(signature)) {
              return {
                success: false,
                error: 'That task was already canceled.',
              };
            }
            completedTaskActions.add(signature);
            throwIfTurnCancelled();
            const result = await cancelFastAgentTask(
              { userId, apiBaseUrl },
              target.taskId,
            );
            if (result.success) {
              currentTasks.delete(target.taskId);
            }
            return result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.prepareServiceCredential:
          case FAST_AGENT_NATIVE_TOOL_NAMES.listServiceCredentials: {
            const unavailable = (reason: string, nameReason = false) => {
              console.warn(
                `[Fast Agent] ${call.name} unavailable (reason=${reason})`,
              );
              const guidance =
                reason === 'human_turn_required'
                  ? 'New integration-key approvals require a human-authored turn. Ask the user to reply so you can continue.'
                  : reason === 'actor_owner_mismatch'
                    ? 'Integration-key tools are unavailable because the task actor does not own this session. Ask the session owner to reply so you can continue.'
                    : 'Integration-key tools are unavailable because this turn has no acting user. Ask the user to reply so you can continue.';
              return {
                success: false,
                error: nameReason
                  ? `${guidance} (reason: ${reason})`
                  : 'Secret request unavailable',
              };
            };
            try {
              if (
                platformEvent &&
                (!serviceCredentialPlatformActorUserId ||
                  serviceCredentialPlatformActorUserId !== userId)
              ) {
                const reason =
                  serviceCredentialPlatformActorUserId &&
                  serviceCredentialPlatformActorUserId !== userId
                    ? 'actor_owner_mismatch'
                    : (serviceCredentialPlatformDenialReason ??
                      'no_acting_user');
                return unavailable(reason, true);
              }
              if (!currentUser.serviceCredentialToolsEnabled) {
                return unavailable('inactive_actor');
              }
              if (
                platformEvent &&
                call.name ===
                  FAST_AGENT_NATIVE_TOOL_NAMES.prepareServiceCredential
              ) {
                return unavailable('human_turn_required', true);
              }
              const schema =
                call.name ===
                FAST_AGENT_NATIVE_TOOL_NAMES.prepareServiceCredential
                  ? serviceCredentialPrepareToolSchema
                  : z.object({}).strict();
              const args = schema.safeParse(call.args);
              if (!args.success) {
                const fields = [
                  ...new Set(
                    args.error.issues.map((issue) =>
                      issue.path.length ? issue.path.join('.') : 'arguments',
                    ),
                  ),
                ];
                console.warn(
                  `[Fast Agent] ${call.name} unavailable (reason=invalid_arguments)`,
                );
                return {
                  success: false,
                  error: `Invalid arguments: ${fields.join(', ')}. Check the integration label, HTTPS origin, credential header, and approved methods.`,
                };
              }
              if (!userId) return unavailable('actor_missing');
              const canonicalSession = await getSessionForFastConversation(
                db,
                session.id,
              );
              if (!canonicalSession) return unavailable('session_not_bound');
              throwIfTurnCancelled();
              const context = { sessionId: canonicalSession.id, userId };
              const sessionUrl = new URL(
                `${Env.R_APP_URL}/sessions/${encodeURIComponent(canonicalSession.id)}`,
              );
              sessionUrl.hash = 'integrations';
              if (
                call.name ===
                FAST_AGENT_NATIVE_TOOL_NAMES.prepareServiceCredential
              ) {
                const pending = await prepareServiceCredential(
                  context,
                  serviceCredentialPrepareSchema.parse(args.data),
                );
                return { pending, sessionUrl: sessionUrl.toString() };
              }
              return {
                ...(await listServiceCredentialApprovals(context)),
                sessionUrl: sessionUrl.toString(),
              };
            } catch (error) {
              return unavailable(
                error instanceof Error ? error.name || 'Error' : 'unknown',
              );
            }
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.stopTask: {
            const args = stopTaskArgsSchema.parse(call.args);
            const target = selectActiveTaskId(args.taskId, currentTasks);
            if (!target.taskId) return { success: false, error: target.error };
            const targetTask = currentTasks.get(target.taskId);
            if (
              targetTask?.status !== undefined &&
              !(activeRunStatuses as readonly RunStatus[]).includes(
                targetTask.status,
              )
            ) {
              return {
                success: false,
                error: `Task ${target.taskId} is not active in this conversation.`,
              };
            }
            const signature = `stop_task:${target.taskId}`;
            if (completedTaskActions.has(signature)) {
              return {
                success: false,
                error: 'That task was already stopped.',
              };
            }
            completedTaskActions.add(signature);
            throwIfTurnCancelled();
            const result = await stopFastAgentTask(
              { userId, apiBaseUrl },
              { taskId: target.taskId, userInitiated: args.userInitiated },
            );
            return result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.manageWakeups: {
            const args = manageWakeupsInputSchema.parse(
              normalizeManageWakeupsArgs(call.args),
            );

            throwIfTurnCancelled();

            const result = await handleManageWakeupsToolCall(
              { conversationId: session.id, userId },
              args,
            );
            if (
              args.action === 'cancel' &&
              args.wakeupId &&
              result.success === true &&
              result.cancelled === true
            ) {
              adapter.onWakeupCancelled?.(args.wakeupId);
            }
            return result;
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.manageGoal: {
            const args = manageGoalArgsSchema.parse(call.args);
            throwIfTurnCancelled();
            if (args.action === 'get') {
              const goal = await getSessionGoalForConversation(session.id);
              return { success: true, goal };
            }
            if (!sessionGoal?.generation) {
              return {
                success: false,
                error: 'There is no active session goal.',
              };
            }
            if (args.action === 'blocked' && !args.reason) {
              return {
                success: false,
                error: 'A concrete blocker reason is required.',
              };
            }
            const result = await markSessionGoalForConversation({
              conversationId: session.id,
              generation: sessionGoal.generation,
              status: args.action,
              ...(args.reason ? { reason: args.reason } : {}),
            });
            if (result.updated || result.reason === 'not_active') {
              await cancelSessionGoalContinuationWakeups(session.id);
            }
            return { success: result.updated, ...result };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.retryTaskStart: {
            if (!platformEvent || !adapter.retryTaskStart) {
              return {
                success: false,
                error: 'Task-start retry is unavailable for this turn.',
              };
            }
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before retrying delegated work.',
              };
            }
            if (retriedTaskStart) {
              return { success: false, error: 'Startup was already retried.' };
            }
            retriedTaskStart = true;
            throwIfTurnCancelled();
            return await adapter.retryTaskStart();
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.saveMemory: {
            const args = saveMemoryArgsSchema.parse(call.args);
            if (!(await isBrainEnabled())) {
              return {
                success: false,
                error: 'This deployment has no Brain configured.',
              };
            }
            throwIfTurnCancelled();
            const result = await appendFastAgentMemory(
              db,
              session.id,
              args.memory,
            );
            if (!result.saved) {
              return {
                success: false,
                error:
                  result.reason === 'private_conversation'
                    ? 'Private sessions cannot write to shared memory.'
                    : "This conversation's memory is full. Start a new conversation to save further memories.",
              };
            }
            agentSavedMemoryThisTurn = true;
            return {
              success: true,
              saved: true,
              note: 'Saved. The memory becomes searchable after the next ingestion pass.',
            };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.updatePersonalization: {
            if (platformEvent) {
              return {
                success: false,
                error:
                  'Personalization learning is unavailable for platform events.',
              };
            }
            const args = updatePersonalizationArgsSchema.parse(call.args);
            const result = await enqueueUserPersonalizationUpdate({
              userId,
              fastConversationId: session.id,
              ...args,
            });
            return result.saved
              ? { success: true, saved: true }
              : {
                  success: false,
                  saved: false,
                  reason: result.reason ?? 'unknown',
                };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.offerCapability: {
            if (conversation.surface !== 'web' || !adapter.offerCapability) {
              return {
                success: false,
                error:
                  'Trusted capability cards are available only to administrators in web sessions.',
              };
            }
            const requestedArgs = fastAgentCapabilityOfferInputSchema.parse(
              call.args,
            );
            captureFastAgentCapabilityOffer({
              userId,
              capability: requestedArgs.capability,
              outcome: 'requested',
              advancedInitialSetup: setupSession,
            });
            let args;
            try {
              args = await adapter.offerCapability(requestedArgs);
            } catch (error) {
              captureFastAgentCapabilityOffer({
                userId,
                capability: requestedArgs.capability,
                outcome: 'unavailable',
                advancedInitialSetup: setupSession,
              });
              throw error;
            }
            const [pending] = canonicalConversationId
              ? await db.execute<{ offer_id: string }>(sql`
                  select offer.payload ->> 'offerId' as offer_id
                  from fast_agent_messages offer
                  where offer.conversation_id = ${canonicalConversationId}
                    and offer.event_type = ${ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer}
                    and offer.payload ->> 'capability' = ${args.capability}
                    and not exists (
                      select 1 from fast_agent_messages response
                      where response.conversation_id = offer.conversation_id
                        and response.event_type = ${ACP_ENVELOPE_EVENT_TYPES.CapabilityOfferResponse}
                        and response.payload ->> 'offerId' = offer.payload ->> 'offerId'
                    )
                  order by offer.ts desc
                  limit 1
                `)
              : [];
            if (pending?.offer_id) {
              captureFastAgentCapabilityOffer({
                userId,
                capability: args.capability,
                outcome: 'deduplicated',
                advancedInitialSetup: setupSession,
              });
              visibleUpdatePosted = true;
              closedInstructionVersions.add(instructionVersion);
              return {
                success: true,
                duplicate: true,
                offerId: pending.offer_id,
                closed: true,
              };
            }
            const offerEvent = allocateCanonicalEvent(
              `capability_offer:${nextTurnSeq++}`,
            );
            const offerId = `cap:${offerEvent.eventId}`;
            await persistCanonicalMessage(
              {
                ...offerEvent,
                turnId,
                ts: Date.now(),
                eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
                role: 'assistant',
                contentBlocks: [{ type: 'text', text: args.message }],
                metadata: { visibleInTranscript: true },
                payload: { offerId, status: 'pending', ...args },
                source: conversation.surface,
                nativeSessionId: activeOpenCodeSessionId,
              },
              true,
            );
            captureFastAgentCapabilityOffer({
              userId,
              capability: args.capability,
              outcome: 'shown',
              advancedInitialSetup: setupSession,
            });
            visibleUpdatePosted = true;
            closedInstructionVersions.add(instructionVersion);
            return { success: true, offerId, closed: true };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.requestUserInput: {
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued'
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before requesting a response from the automation owner.',
              };
            }
            if (conversation.surface !== 'web') {
              return {
                success: false,
                error: 'Structured input is available only in web sessions.',
              };
            }
            const args = requestUserInputArgsSchema.parse(call.args);
            if (!args) {
              return {
                success: false,
                error: 'Pass either questions to ask or a trusted preset name.',
              };
            }
            const genericQuestions =
              'questions' in args ? args.questions : undefined;
            let preset = 'preset' in args ? args.preset : undefined;
            if (
              !preset &&
              setupSession &&
              genericQuestions?.some((question) =>
                question.id.startsWith('setup-tools-'),
              )
            ) {
              preset = 'setup_integrations';
            }
            if (preset && (!setupSession || !adapter.resolveUserInputPreset)) {
              return {
                success: false,
                error:
                  'That trusted input preset is unavailable in this session.',
              };
            }
            const setupIntegrationAnswers =
              'setupIntegrationAnswers' in args
                ? args.setupIntegrationAnswers
                : undefined;
            const questions = preset
              ? setupIntegrationAnswers !== undefined
                ? await adapter.resolveUserInputPreset!(
                    preset,
                    setupIntegrationAnswers,
                  )
                : await adapter.resolveUserInputPreset!(preset)
              : genericQuestions!;
            if (preset && questions.length === 0) {
              visibleUpdatePosted = true;
              closedInstructionVersions.add(instructionVersion);
              return { success: true, completed: true, closed: true };
            }
            for (const question of questions) {
              if (question.options && question.isSecret) {
                return {
                  success: false,
                  error:
                    'Secret questions must use free-text answers, not options.',
                };
              }
              if (question.multiple && !question.options) {
                return {
                  success: false,
                  error:
                    'Multi-select questions require options to choose from.',
                };
              }
            }
            const inputEvent = allocateCanonicalEvent(
              `input_request:${nextTurnSeq++}`,
            );
            const requestId = `rui:${inputEvent.eventId}`;
            throwIfTurnCancelled();
            await persistCanonicalMessage(
              {
                ...inputEvent,
                turnId,
                ts: Date.now(),
                eventType: ACP_ENVELOPE_EVENT_TYPES.RequestUserInput,
                role: 'assistant',
                contentBlocks: [
                  {
                    type: 'text',
                    text: questions
                      .map((question) => question.question)
                      .join('\n'),
                  },
                ],
                metadata: { visibleInTranscript: true },
                payload: {
                  requestId,
                  status: 'pending',
                  ...(preset ? { preset } : {}),
                  sessionId: session.id,
                  turnId,
                  callId: requestId,
                  questions,
                },
                source: conversation.surface,
                nativeSessionId: activeOpenCodeSessionId,
              },
              true,
            );
            await adapter.requestUserInput?.({
              requestId,
              ...(preset ? { preset } : {}),
              questions,
            });
            userAttention = {
              kind: 'input_needed',
              presentationKind: 'input',
              eventId: requestId,
              message: questions
                .map((question) => question.question)
                .join('\n'),
              manual: userAttention.manual,
            };
            userAttentionReady = true;
            visibleUpdatePosted = true;
            closedInstructionVersions.add(instructionVersion);
            return { success: true, requestId, closed: true };
          }

          case FAST_AGENT_NATIVE_TOOL_NAMES.findIntegrationTools: {
            return describeIntegrationTools(
              findIntegrationToolsArgsSchema.parse(call.args),
            );
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.listRepositories: {
            const args = listRepositoriesArgsSchema.parse(call.args);
            throwIfTurnCancelled();
            return {
              success: true,
              ...(await listActiveRepositories({
                ...(args.query ? { query: args.query } : {}),
                ...(args.offset ? { offset: args.offset } : {}),
                ...(args.limit ? { limit: args.limit } : {}),
              })),
            };
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.inspectImages: {
            return inspectTurnImages(inspectImagesArgsSchema.parse(call.args));
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.callIntegrationTool: {
            const args = callIntegrationToolArgsSchema.parse(call.args);
            if (
              automationLaunchGateRequired &&
              automationLaunchGateState !== 'continued' &&
              args.integrationId === ROOMOTE_MCP_ID &&
              args.toolName === CHAT_MESSAGE_SEND_TOOL_NAME
            ) {
              return {
                success: false,
                error:
                  'Call evaluate_automation_launch_criteria before sending a chat message.',
              };
            }
            if (isFastAgentNativeIntegration(args.integrationId)) {
              return nativeIntegrationError(args.integrationId);
            }
            return executeMcpTool({
              integrationId: args.integrationId,
              toolName: args.toolName,
              args: args.args ?? {},
            });
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.evaluateAutomationLaunchCriteria: {
            if (!automationLaunchGateRequired) {
              return {
                success: false,
                error:
                  'This automation has no saved launch criteria to evaluate.',
              };
            }
            if (!adapter.evaluateAutomationLaunchCriteria) {
              return {
                success: false,
                error:
                  'The launch criteria check is unavailable for this automation session.',
              };
            }
            const args = automationLaunchCriteriaArgsSchema.parse(call.args);
            const decision = await evaluateAutomationLaunchGate(
              args.findingsReport,
              instructionVersion,
            );
            return {
              success: true,
              decision,
              ...(decision === 'stop' ? { closed: true } : {}),
            };
          }
          case FAST_AGENT_NATIVE_TOOL_NAMES.ignoreEvent: {
            ignoreEventArgsSchema.parse(call.args);
            if (platformEvent && platformEventVisibility === 'required') {
              return {
                success: false,
                error: 'This platform event requires a user-visible closeout.',
              };
            }
            if (steeredDirectedFollowUp) {
              return {
                success: false,
                error:
                  'A directed human follow-up requires a user-visible reply.',
              };
            }
            if (!reactionInput && !platformEvent && !allowSilentAmbientReply) {
              return {
                success: false,
                error:
                  'Only a reaction, optional platform event, or eligible ambient human message may be ignored.',
              };
            }
            closedInstructionVersions.add(instructionVersion);
            return { success: true, ignored: true, closed: true };
          }
        }
      } catch (error) {
        return toolFailure(error);
      } finally {
        recordToolFinished();
      }
    };

    const executeNativeTool = async (
      call: FastAgentNativeToolCall,
    ): Promise<unknown> => {
      activeToolExecutions += 1;
      try {
        if (call.name === FAST_AGENT_NATIVE_TOOL_NAMES.callIntegrationTool) {
          return await executeNativeToolInner(call);
        }
        const canonicalToolEvent = await beginCanonicalToolEvent({
          title: call.name,
          args: call.args,
          nativeSessionId: call.sessionId,
          kind: getFastAgentNativeAcpKind(call.name),
        });
        try {
          const result = await executeNativeToolInner(
            call,
            canonicalToolEvent.canonicalEvent.eventId,
          );
          await finishCanonicalToolEvent(
            canonicalToolEvent,
            result,
            call.sessionId,
          );
          return result;
        } catch (error) {
          await finishCanonicalToolEvent(
            canonicalToolEvent,
            toolFailure(error),
            call.sessionId,
          );
          throw error;
        }
      } finally {
        activeToolExecutions -= 1;
        schedulePendingHumanSteerDrain();
      }
    };

    const turnPromptInput = await prepareImagesForPrompt(
      getFastAgentImageFiles(images),
      serializeFastAgentMessages(turnMessages),
    );
    const imageFiles = turnPromptInput.files;
    const serializedTurnPrompt = turnPromptInput.text;
    let inferenceAttemptNumber = 0;
    const persistOpenCodeSession = async (openCodeSessionId: string) => {
      if (durableOpenCodeSessionId === openCodeSessionId) return;
      await setFastAgentOpenCodeSession({
        sessionId: session.id,
        openCodeSessionId,
      });
      durableOpenCodeSessionId = openCodeSessionId;
      session.openCodeSessionId = openCodeSessionId;
    };
    const recordedCloseout = previousAttempt
      ? findRecordedCloseout(previousAttempt.events)
      : null;
    if (recordedCloseout) {
      if (recordedCloseout.kind === 'delivered') {
        console.info(
          `[Fast Agent] Resumed turn ${turnId} already delivered its closeout; settling without a model request.`,
        );
        closedInstructionVersions.add(currentInstructionVersion);
        lastVisibleMessage = recordedCloseout.text;
        visibleUpdatePosted = true;
        userAttention = {
          kind:
            recordedCloseout.purpose === 'clarification'
              ? 'input_needed'
              : 'result_ready',
          presentationKind:
            recordedCloseout.purpose === 'clarification' ? 'input' : 'response',
          eventId: turnId,
          message: recordedCloseout.text,
          manual: userAttention.manual,
        };
        userAttentionReady = true;
      } else {
        console.info(
          `[Fast Agent] Resumed turn ${turnId} was cut off inside its closeout; posting it again.`,
        );
        await postReply({
          purpose: recordedCloseout.purpose,
          message: recordedCloseout.text,
        });
      }
      await settleDurableTurn();
      await settleFastTurnStatusJudgment(
        session.id,
        turnId,
        Boolean(lastVisibleMessage || visibleUpdatePosted),
      ).catch((error) => {
        console.warn(
          `[sessions] Failed to queue the settled status judgment: ${formatErrorForLog(error)}`,
        );
      });
      await mirrorPendingMessages();
      await notifyUserAttention();
      return lastVisibleMessage;
    }
    diagnostics.markInferenceQueued();
    const brainEnabled = await isBrainEnabled();
    const toolApprovalRulesHash = toolApprovalRules?.hash ?? null;
    const toolConfigFingerprint = JSON.stringify({
      brainEnabled,
      toolApprovalRulesHash,
    });
    const previousToolConfigState = fastAgentToolConfigStates.get(session.id);
    const toolConfigDisposeInstance = shouldDisposeInstanceForToolConfig({
      recordedHash:
        previousToolConfigState === undefined
          ? undefined
          : previousToolConfigState.confirmed
            ? previousToolConfigState.fingerprint
            : null,
      currentHash: toolConfigFingerprint,
    });
    const toolConfigDisposeState = toolConfigDisposeInstance
      ? { completed: false }
      : undefined;
    if (toolConfigDisposeInstance) {
      console.info(
        `[Fast Agent] Tool configuration changed for session ${session.id}; refreshing the OpenCode instance.`,
      );
    }
    fastAgentToolConfigStates.set(session.id, {
      fingerprint: toolConfigFingerprint,
      confirmed: !toolConfigDisposeInstance,
    });
    const promptTextPromise = fastAgentOpenCodeSessionManager.run({
      conversationId: session.id,
      persistedSessionId: session.openCodeSessionId,
      prompt: serializedTurnPrompt,
      bootstrapPrompt: () =>
        withTurnImageNotice(
          serializeFastAgentMessages([
            ...bootstrapMessages,
            ...injectedHumanFollowUpMessages,
          ]),
        ),
      onPathSelected: (path) => {
        diagnostics.recordSessionPath(path);
        console.info(`[Fast Agent] OpenCode session path=${path}.`);
      },
      execute: async (
        openCodeSession,
        selectedPrompt,
        { path: sessionPath, validateSession },
      ) => {
        diagnostics.markInferenceSetupStarted();
        const spillBudget = createFastAgentSpillTurnBudget();
        const skillStore = new FastAgentSkillStore(
          undefined,
          new RemoteFastAgentRepositorySkillSource({
            allowedEnvironmentIds: availableEnvironments.map(
              (environment) => environment.id,
            ),
          }),
          new RemoteFastAgentSettingsSkillSource({
            allowedEnvironmentIds: availableEnvironments.map(
              (environment) => environment.id,
            ),
          }),
          new RemoteFastAgentInstanceSkillSource(userId),
        );
        const nativeRuntime = await getFastAgentNativeToolRuntime(
          session.id,
          availableIntegrations,
          {
            surface: conversation.surface,
            serviceCredentialToolsEnabled:
              currentUser.serviceCredentialToolsEnabled,
            serviceCredentialPrepareEnabled:
              currentUser.serviceCredentialToolsEnabled && !platformEvent,
            addRemoteMcpEnabled: !platformEvent,
            automationLaunchCriteriaEnabled: automationLaunchGateRequired,
            brainEnabled,
            ...(toolApprovalRules
              ? {
                  toolApprovalPermission: integrationToolApprovalRulesToConfig(
                    toolApprovalRules.rules,
                  ),
                }
              : {}),
          },
        );
        codeModeIntegrationsActiveForTurn =
          nativeRuntime.codeModeIntegrationsActive;
        codeModeMcpCapabilityForTurn = nativeRuntime.codeModeIntegrationsActive
          ? nativeRuntime.mcpCapability
          : null;
        codeModeDirectoryForTurn = nativeRuntime.codeModeIntegrationsActive
          ? nativeRuntime.directory
          : null;
        codeModeMountedIntegrationIdsForTurn = new Set(
          nativeRuntime.codeModeIntegrationsActive
            ? availableIntegrations.map((integration) => integration.id)
            : [],
        );
        codeModeServerNamesForTurn = buildFastAgentCodeModeServerNames(
          availableIntegrations.map((integration) => integration.id),
        );
        codeModeOpenCodeServerUrl = null;
        const unbindExecutors = new Set<() => void>();
        const boundSubagentSessionIDs = new Set<string>();
        const unbindAllExecutors = () => {
          for (const unbind of unbindExecutors) unbind();
          unbindExecutors.clear();
          boundSubagentSessionIDs.clear();
        };
        let promptForAttempt = selectedPrompt;
        let imageFilesForAttempt =
          sessionPath === 'fallback_rebuild'
            ? [...imageFiles, ...injectedHumanFollowUpFiles]
            : imageFiles;
        let promptKind: FastAgentPromptKind =
          sessionPath === 'warm' || sessionPath === 'cold_resume'
            ? 'turn_delta'
            : 'bootstrap';
        let attemptSessionPath = sessionPath;
        let promptTimeoutMs: number | null = null;
        let resolvedInferenceModel: string | undefined;
        const captureInferenceContext = (
          attemptScope: 'prompt_submission' | 'provider_retry',
          providerRetryAttempt?: number,
        ) => {
          captureFastAgentInferenceContext({
            userId,
            sessionId: session.id,
            turnId,
            systemPrompt: system,
            surface: conversation.surface,
            turnSource,
            platformEventHandling,
            platformEventKind,
            sessionPath: attemptSessionPath,
            promptKind,
            attemptNumber: inferenceAttemptNumber,
            attemptScope,
            providerRetryAttempt,
            releasePresent: Boolean(releaseVersion),
            environmentCount: availableEnvironments.length,
            taskModelCount: taskModelOptions.models.length,
            activeTaskCount: resolvedActiveTasks.length,
            integrationCount: availableIntegrations.length,
            integrationToolCount: availableIntegrations.reduce(
              (count, integration) => count + integration.tools.length,
              0,
            ),
            memoryIntegrationCount: availableIntegrations.filter(
              (integration) => isMemoryMcpServer(integration.id),
            ).length,
            compatibilityMessageCount: session.compatibilityMessages.length,
            suppliedThreadMessageCount: threadContext.length,
            threadContextAttached:
              promptKind === 'bootstrap' ||
              promptKind === 'clean_retry_bootstrap'
                ? bootstrapThreadContextPresent
                : promptKind === 'turn_delta'
                  ? turnThreadContextPresent
                  : false,
            senderContextPresent: Boolean(
              currentMessageSender?.slackUserId ||
              currentMessageSender?.displayName ||
              currentMessageSender?.githubLogin,
            ),
            directedAtRoomote: platformEvent ? null : resolvedDirectedAtRoomote,
            allowSilentAmbientReply,
            peerDirectedTurn: resolvedPeerDirectedTurn,
            agentContextPresent: Boolean(currentMessageAgentContext),
            inputImageCount: imageFiles.length,
            attachedImageCount: imageFilesForAttempt.length,
            degradedComponents: [...degradedContextComponents],
          });
        };
        const unbindMcpExecutor = bindFastAgentMcpToolExecutor(
          nativeRuntime.mcpCapability,
          executeMcpTool,
        );
        const canRetryInference = (error: unknown) =>
          !signal?.aborted &&
          !isInstructionClosed() &&
          (!nativeToolInvoked || openCodeSession.id !== undefined) &&
          !isNonTaskOpenCodePromptTimeoutError(error) &&
          !isNonTaskOpenCodeSessionValidationError(error);
        let pendingFallback: { error: Error; retriesUsed: number } | null =
          null;
        try {
          if (signal) {
            markFastAgentShutdownCloseoutPending(signal);
          }
          settledLoopRetries = 0;
          const result = await runFastAgentInferenceWithRetries(
            async (retriesUsed) => {
              loopRetries = retriesUsed;
              promptProviderRetries = 0;
              const providerRetryAbortController = new AbortController();
              const closeoutAbortController = new AbortController();
              const promptSignal = AbortSignal.any([
                ...(signal ? [signal] : []),
                providerRetryAbortController.signal,
                closeoutAbortController.signal,
              ]);
              let providerRetryTimeout:
                | ReturnType<typeof setTimeout>
                | undefined;
              const attemptStartedAt = Date.now();
              let attemptDeadlineMs =
                promptTimeoutMs === null
                  ? null
                  : attemptStartedAt + promptTimeoutMs;
              let attemptSettled = false;
              const findFailureForFallback = (
                providerMessage: string,
                waitIsTooLong: boolean,
              ): typeof pendingFallback => {
                const error = new Error(providerMessage);
                if (
                  orchestrationFallbacks.length === 0 ||
                  !canRetryInference(error)
                ) {
                  return null;
                }
                const activeModelRetries = countActiveModelRetries();
                const retriesUsed = waitIsTooLong
                  ? Math.max(
                      activeModelRetries,
                      MODEL_FALLBACK_PROVIDER_ERROR_RETRIES,
                    )
                  : activeModelRetries;
                if (!classifyModelFallbackTrigger(error, { retriesUsed })) {
                  return null;
                }
                if (!nextOrchestrationFallback()) {
                  chainExhausted = true;
                  return null;
                }
                return { error, retriesUsed };
              };
              const endPromptForFallback = (
                providerMessage: string,
                waitIsTooLong: boolean,
              ): boolean => {
                const failure = findFailureForFallback(
                  providerMessage,
                  waitIsTooLong,
                );
                if (!failure) return false;
                pendingFallback = failure;
                providerRetryAbortController.abort(failure.error);
                return true;
              };
              let promptStarted = false;
              let providerRetryEventCount = 0;
              try {
                inferenceAttemptNumber += 1;
                resolvedInferenceModel = undefined;
                captureInferenceContext('prompt_submission');
                const approvalNotificationSurface =
                  isFastAgentApprovalChatSurface(conversation.surface)
                    ? conversation.surface
                    : undefined;
                let priorHumanMessagesPromise: Promise<string[]> | undefined;
                const resolvePriorHumanMessages = () =>
                  (priorHumanMessagesPromise ??=
                    listRecentFastAgentHumanUserPromptTexts({
                      conversationId: session.id,
                      beforeTs: userPromptTs,
                      currentEventId: userEvent.eventId,
                    }));
                const toolApprovalBridge = toolApprovalRules
                  ? createFastAgentToolApprovalBridge({
                      sessionId: toolApprovalSessionId,
                      userId: toolApprovalDeciderUserId,
                      surface: conversation.surface as FastAgentSurface,
                      integrations: availableIntegrations,
                      autoToolKeys: toolApprovalRules.autoToolKeys,
                      resolveUserRequest: async () =>
                        resolveFastAgentToolApprovalUserRequest({
                          turnSource,
                          substantiveHumanInput,
                          question,
                          priorHumanMessages: await resolvePriorHumanMessages(),
                          steeredHumanRequests,
                        }),
                      resolveSessionUserMessages: async () =>
                        resolveFastAgentToolApprovalSessionUserMessages({
                          turnSource,
                          substantiveHumanInput,
                          question,
                          priorHumanMessages: await resolvePriorHumanMessages(),
                          steeredHumanRequests,
                        }),
                      resolveAgentMessageRepliedTo: async () =>
                        turnSource === 'human'
                          ? findFastAgentRepliesBeforeHumanPrompt({
                              conversationId: session.id,
                              beforeTs: userPromptTs,
                              currentEventId: userEvent.eventId,
                            })
                          : undefined,
                      resolveRecentToolResults: () =>
                        findRecentFastAgentToolResults({
                          conversationId: session.id,
                        }),
                      resolveSessionOwner: async () =>
                        toolApprovalOwnerUserId
                          ? resolveSessionIntegrationToolAutoOwner({
                              conversationId: session.id,
                              ownerUserId: toolApprovalOwnerUserId,
                            })
                          : undefined,
                      signal: promptSignal,
                      onAutoSuspended: async (tool) => {
                        const message = formatFastAgentAutoPausedNotice(tool);
                        await postRecordedSystemCloseout(
                          message,
                          () =>
                            postReply(
                              { purpose: 'clarification', message },
                              true,
                            ),
                          'clarification',
                        );
                      },
                      ...(approvalNotificationSurface
                        ? {
                            notify: async (approval) => {
                              const sessionUrl = buildFastSessionUrl(
                                approvalNotificationSurface,
                                session.id,
                              );
                              await adapter.postReply({
                                purpose: 'progress',
                                message: `Approval needed: ${approval.integrationId} wants to run ${approval.toolName}. Allow or reject it in the session: ${sessionUrl}`,
                                toolApproval: approval,
                              });
                            },
                          }
                        : {}),
                    })
                  : undefined;
                const resultPromise =
                  generateTrackedNonTaskTextInOpenCodeSession(
                    {
                      userId,
                      fastConversationId: session.id,
                      surface:
                        NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
                      modelRole: FAST_AGENT_MODEL_ROLE,
                      ...(model ? { model } : {}),
                      ...(reasoningEffort ? { reasoningEffort } : {}),
                      timeoutMs: promptTimeoutMs,
                      maxProviderRetryAttempts:
                        FAST_AGENT_INFERENCE_MAX_RETRIES,
                      system,
                      prompt: promptForAttempt,
                      onProviderRetry: async (event) => {
                        providerRetryEventCount += 1;
                        captureInferenceContext(
                          'provider_retry',
                          event.attempt,
                        );
                        if (
                          promptTimeoutMs === null &&
                          providerRetryTimeout === undefined
                        ) {
                          attemptDeadlineMs =
                            Date.now() +
                            FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS;
                          providerRetryTimeout = setTimeout(() => {
                            providerRetryAbortController.abort(
                              new NonTaskOpenCodePromptTimeoutError(
                                FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS,
                              ),
                            );
                          }, FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS);
                          providerRetryTimeout.unref();
                        }
                        promptProviderRetries = event.attempt;
                        const waitIsTooLong =
                          event.nextRetryAtMs !== undefined &&
                          event.nextRetryAtMs - Date.now() >=
                            FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS;
                        try {
                          await reportProviderRetryEvent(
                            event,
                            findFailureForFallback(
                              event.message,
                              waitIsTooLong,
                            ) !== null,
                          );
                        } catch (noticeError) {
                          console.warn(
                            `[Fast Agent] Failed to post provider retry notice: ${formatErrorForLog(noticeError)}`,
                          );
                        }
                        if (attemptSettled || promptSignal.aborted) return;
                        if (
                          endPromptForFallback(event.message, waitIsTooLong)
                        ) {
                          return;
                        }
                        if (event.nextRetryAtMs !== undefined) {
                          const parkedUntil = await deferInferenceRetry({
                            failure: classifyNonTaskInferenceError(
                              new Error(event.message),
                            ),
                            attemptNumber: durableRetriesConsumed + 1,
                            delayMs: Math.max(
                              0,
                              event.nextRetryAtMs - Date.now(),
                            ),
                            inProcessAttempt: event.attempt,
                          });
                          if (parkedUntil) {
                            providerRetryAbortController.abort(
                              new FastAgentDurableRetryScheduledError(
                                parkedUntil,
                              ),
                            );
                            return;
                          }
                          if (
                            attemptDeadlineMs !== null &&
                            event.nextRetryAtMs >= attemptDeadlineMs
                          ) {
                            endPromptForFallback(event.message, true);
                          }
                        }
                      },
                      ...(imageFilesForAttempt.length
                        ? { files: imageFilesForAttempt }
                        : {}),
                    },
                    openCodeSession,
                    {
                      directory: nativeRuntime.directory,
                      env: nativeRuntime.env,
                      onServerLeased: (url) => {
                        codeModeOpenCodeServerUrl = url;
                      },
                      permission: FAST_AGENT_SESSION_PERMISSIONS,
                      ...(toolConfigDisposeState
                        ? {
                            disposeInstanceBeforeSession:
                              toolConfigDisposeState,
                          }
                        : {}),
                      ...(nativeRuntime.codeModeIntegrationsActive
                        ? { reconnectFailedMcpServers: true }
                        : {}),
                      ...(toolApprovalBridge
                        ? { onPermissionAsked: toolApprovalBridge.handleAsk }
                        : {}),
                      signal: promptSignal,
                      promptOnlySubagents: true,
                      trackSessionTreeUsage: true,
                      validateSession,
                      tools: FAST_AGENT_SESSION_TOOL_FILTER,
                      onModelResolved: (model) => {
                        resolvedInferenceModel = model;
                        lastResolvedInferenceModel = model;
                        diagnostics.recordModelResolved(model);
                      },
                      onMessageCompleted: (message) => {
                        diagnostics.recordAssistantMessageCompleted(message);
                        completedOpenCodeMessage = message;
                        completedOpenCodeInstructionVersion =
                          getInstructionVersion(message.id ?? undefined);
                        turnProgressMarker += 1;
                        noteActiveModelProgress();
                        noteInferenceRecoveryProgress();
                      },
                      onAssistantMessageStarted: async (
                        message: NonTaskOpenCodeAssistantMessage,
                      ) => {
                        diagnostics.recordAssistantMessageStarted();
                        assistantInstructionVersions.set(
                          message.id,
                          currentInstructionVersion,
                        );
                        if (!isInstructionClosed()) return;
                        await activeHumanSteerPoll.catch(() => undefined);
                        if (
                          !isInstructionClosed() ||
                          activeToolExecutions > 0 ||
                          closeoutAbortController.signal.aborted
                        ) {
                          return;
                        }
                        diagnostics.recordCloseoutAbort();
                        closeoutAbortController.abort(
                          new FastAgentTurnClosedError(),
                        );
                      },
                      onAssistantMessageCompleted: (message) => {
                        diagnostics.recordAssistantMessageCompleted(message);
                        return schedulePendingHumanSteerDrain();
                      },
                      onPromptStarted: (setupTiming) => {
                        promptStarted = true;
                        diagnostics.markInferenceStarted();
                        diagnostics.recordInferenceSetupTiming(setupTiming);
                      },
                      onNativeSteerReady: (steer) => {
                        nativeSteer = steer;
                        schedulePendingHumanSteerDrain();
                      },
                      onNativeSteerClosed: () => {
                        nativeSteer = undefined;
                      },
                      onSessionReady: async (openCodeSessionID) => {
                        activeOpenCodeSessionId = openCodeSessionID;
                        diagnostics.recordOpenCodeSessionReady(
                          openCodeSessionID,
                        );
                        unbindAllExecutors();
                        unbindExecutors.add(
                          bindFastAgentNativeToolExecutor(
                            openCodeSessionID,
                            session.id,
                            executeNativeTool,
                            {
                              allowSkillAccess: true,
                              allowSpillRecovery: true,
                              skillStore,
                              spillBudget,
                              recordSkillToolCall: async (record) => {
                                const finishRecord =
                                  diagnostics.recordNativeToolStarted(
                                    record.name,
                                  );
                                try {
                                  const event = await beginCanonicalToolEvent({
                                    title: record.name,
                                    args: record.args,
                                    nativeSessionId: openCodeSessionID,
                                    kind:
                                      record.name ===
                                      FAST_AGENT_NATIVE_TOOL_NAMES.loadSkill
                                        ? ACP_TOOL_KINDS.read
                                        : ACP_TOOL_KINDS.list,
                                  });
                                  await finishCanonicalToolEvent(
                                    event,
                                    record.result,
                                    openCodeSessionID,
                                  );
                                } finally {
                                  finishRecord();
                                }
                              },
                            },
                          ),
                        );
                      },
                      onSubagentSessionReady: (subagentSessionID) => {
                        if (boundSubagentSessionIDs.has(subagentSessionID))
                          return;
                        boundSubagentSessionIDs.add(subagentSessionID);
                        unbindExecutors.add(
                          bindFastAgentNativeToolExecutor(
                            subagentSessionID,
                            session.id,
                            executeSubagentNativeTool,
                            {
                              allowSkillAccess: false,
                              allowSpillRecovery: false,
                              skillStore,
                              spillBudget,
                            },
                          ),
                        );
                      },
                      onParentTaskPartUpdated: persistOpenCodeTaskPart,
                      onAssistantTextUpdated,
                    },
                  );
                const result = await resultPromise.finally(() => {
                  attemptSettled = true;
                });
                noteActiveModelProgress();
                noteInferenceRecoveryProgress();
                captureFastAgentInferenceAttemptOutcome({
                  userId,
                  sessionId: session.id,
                  turnId,
                  surface: conversation.surface,
                  sessionPath: attemptSessionPath,
                  promptKind,
                  attemptNumber: inferenceAttemptNumber,
                  outcome: 'success',
                  stage: !resolvedInferenceModel
                    ? 'model_resolution'
                    : promptStarted
                      ? 'model_generation'
                      : 'opencode_setup',
                  elapsedMs: Date.now() - attemptStartedAt,
                  resolvedModel: resolvedInferenceModel,
                  providerRetryEventCount,
                });
                return result;
              } catch (promptError) {
                if (closeoutAbortController.signal.aborted) {
                  captureFastAgentInferenceAttemptOutcome({
                    userId,
                    sessionId: session.id,
                    turnId,
                    surface: conversation.surface,
                    sessionPath: attemptSessionPath,
                    promptKind,
                    attemptNumber: inferenceAttemptNumber,
                    outcome: 'success',
                    stage: 'model_generation',
                    elapsedMs: Date.now() - attemptStartedAt,
                    resolvedModel: resolvedInferenceModel,
                    providerRetryEventCount,
                  });
                  return '';
                }
                const parked =
                  findFastAgentDurableRetryScheduledError(promptError);
                if (parked) throw parked;
                const error = pendingFallback?.error ?? promptError;
                if (
                  imageFilesForAttempt.length > 0 &&
                  !nativeToolInvoked &&
                  !imageHelperFallbackUsed &&
                  isNonTaskImageInputUnsupportedError(error)
                ) {
                  const fallback = await resolveNonTaskInputModalityDelivery({
                    modality: 'image',
                    modelRole: FAST_AGENT_MODEL_ROLE,
                    ...(model ? { model } : {}),
                    ...(reasoningEffort ? { reasoningEffort } : {}),
                    skipSessionModel: true,
                  }).catch(() => null);
                  if (fallback?.delivery === 'helper') {
                    pendingImageHelperFallback = fallback;
                  }
                }
                const failure = classifyNonTaskInferenceError(error);
                const attemptStage = !resolvedInferenceModel
                  ? 'model_resolution'
                  : promptStarted
                    ? 'model_generation'
                    : 'opencode_setup';
                const attemptElapsedMs = Date.now() - attemptStartedAt;
                captureFastAgentInferenceAttemptOutcome({
                  userId,
                  sessionId: session.id,
                  turnId,
                  surface: conversation.surface,
                  sessionPath: attemptSessionPath,
                  promptKind,
                  attemptNumber: inferenceAttemptNumber,
                  outcome: 'failure',
                  stage: attemptStage,
                  elapsedMs: attemptElapsedMs,
                  failureReason: failure.reason,
                  failureRetryable: failure.retryable,
                  resolvedModel: resolvedInferenceModel,
                  providerRetryEventCount,
                });
                diagnostics.recordInferenceAttemptFailure({
                  attemptNumber: inferenceAttemptNumber,
                  promptKind,
                  stage: attemptStage,
                  elapsedMs: attemptElapsedMs,
                  reason: failure.reason,
                  retryable: failure.retryable,
                  providerRetryEventCount,
                  error,
                });
                throw error;
              } finally {
                if (providerRetryTimeout) {
                  clearTimeout(providerRetryTimeout);
                }
              }
            },
            reportRoomoteInferenceRetry,
            {
              canRetry: canRetryInference,
              retryRejection: (error, failure) =>
                !signal?.aborted &&
                !isInstructionClosed() &&
                !resumedAfterInferenceRetry &&
                !isNonTaskOpenCodePromptTimeoutError(error) &&
                !isNonTaskOpenCodeSessionValidationError(error) &&
                (pendingImageHelperFallback !== null ||
                  failure.reason === 'provider_error') &&
                (!nativeToolInvoked || canParkDurableRetry()),
              consumeRetryBudgetReset: () => {
                if (turnProgressMarker === consumedProgressMarker) {
                  return false;
                }
                consumedProgressMarker = turnProgressMarker;
                if (!nativeToolInvoked || openCodeSession.id === undefined) {
                  return false;
                }
                noteInferenceRecoveryProgress();
                return true;
              },
              switchToFallback: async (error, _failure, turnRetries) => {
                const retriesUsed =
                  pendingFallback?.retriesUsed ??
                  (turnRetries >= FAST_AGENT_MAX_INFERENCE_RETRIES_PER_TURN
                    ? turnRetries
                    : countActiveModelRetries());
                pendingFallback = null;
                chainExhausted = false;
                if (orchestrationFallbacks.length === 0) return false;
                const fromModel = resolveActiveOrchestrationModel();
                if (!fromModel) return false;
                const trigger = classifyModelFallbackTrigger(error, {
                  retriesUsed,
                });
                if (!trigger) return false;
                const fallback = nextOrchestrationFallback();
                if (!fallback) {
                  chainExhausted = true;
                  return false;
                }
                const nextSelection = {
                  model: fallback.modelId,
                  reasoningEffort: fallback.reasoningEffort,
                };
                const fromProvider =
                  getDisplayModelProviderId(fromModel) ?? 'opencode';
                const toProvider =
                  getDisplayModelProviderId(fallback.modelId) ?? 'opencode';
                const errorSummary = redactSecrets(
                  classifyNonTaskInferenceError(error).message,
                ).slice(0, 280);
                const notice = {
                  role: 'orchestration' as const,
                  trigger,
                  fromProvider,
                  fromModelId: fromModel,
                  errorSummary,
                  toProvider,
                  toModelId: fallback.modelId,
                  toReasoningEffort: fallback.reasoningEffort,
                };
                let origin = storedSelection;
                if (storedSelection.model !== null) {
                  try {
                    origin =
                      (await loadFastAgentModelFallbackOrigin({
                        conversationId: session.id,
                        activeModelId: storedSelection.model,
                      })) ?? origin;
                  } catch (originError) {
                    origin = latestSwitchOrigin ?? origin;
                    console.warn(
                      `[Fast Agent] Failed to load the session's starting model: ${formatErrorForLog(originError)}`,
                    );
                  }
                }
                let switched: boolean;
                try {
                  switched = await switchFastAgentConversationModel({
                    conversationId: session.id,
                    expectedModel: storedSelection.model,
                    ...nextSelection,
                    notice: {
                      eventId: `${turnId}:model-fallback:${randomUUID()}`,
                      turnId,
                      turnSeq: nextTurnSeq++,
                      ts: Date.now(),
                      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
                      role: 'assistant',
                      contentBlocks: [
                        { type: 'text', text: 'Switching to fallback model' },
                      ],
                      metadata: {
                        visibleInTranscript: true,
                        [MODEL_FALLBACK_NOTICE_PAYLOAD_KEY]: notice,
                      },
                      payload: {
                        text: 'Switching to fallback model',
                        [MODEL_FALLBACK_NOTICE_PAYLOAD_KEY]: notice,
                      },
                      source: 'roomote',
                    },
                    fallbackState: {
                      origin,
                      parksConsumed: durableRetriesConsumed,
                    },
                  });
                } catch (switchError) {
                  console.error(
                    `[Fast Agent] Failed to store the switch to the fallback model: ${formatErrorForLog(switchError)}`,
                  );
                  return false;
                }
                if (!switched) {
                  orchestrationFallbacks = [];
                  return false;
                }
                const announcement = `Switching to fallback model: ${fromProvider} failed (${errorSummary}). Continuing with ${fallback.modelId}.`;
                let announced = false;
                try {
                  const replacedNotice =
                    (inferenceRetryReply !== undefined ||
                      inferenceRetryNoticeVisible) &&
                    (await replaceInferenceRetryReply(
                      { purpose: 'progress', message: announcement },
                      true,
                    ));
                  if (!replacedNotice && !holdFallbackAnnouncements) {
                    await adapter.postReply({
                      purpose: 'progress',
                      message: announcement,
                    });
                    announced = true;
                  }
                } catch (announcementError) {
                  announced = !holdFallbackAnnouncements;
                  console.warn(
                    `[Fast Agent] Failed to announce the switch to the fallback model: ${formatErrorForLog(announcementError)}`,
                  );
                }
                if (
                  !announced &&
                  !automationReply &&
                  conversation.surface !== 'agentmail'
                ) {
                  heldFallbackAnnouncements.push(announcement);
                }
                void captureInstanceEvent('model_fallback_switched', {
                  fromProvider,
                  fromModel,
                  toProvider,
                  toModel: fallback.modelId,
                });
                leftModelOnTemporaryFailure ||= trigger === 'after_retries';
                failedOrchestrationModels.push(fromModel);
                ({ model, reasoningEffort } = nextSelection);
                storedSelection = nextSelection;
                latestSwitchOrigin = origin;
                settledDurableRetries = durableRetriesConsumed;
                settledLoopRetries = 0;
                return true;
              },
              prepareRetry: () => {
                if (pendingImageHelperFallback) {
                  const fallback = pendingImageHelperFallback;
                  pendingImageHelperFallback = null;
                  imageHelperFallbackUsed = true;
                  imageDeliveryPromise = Promise.resolve(fallback);
                  resolvedImageDelivery = fallback;
                  diagnostics.recordImageDelivery(fallback);
                  const fallbackInput = holdImagesForPrompt(
                    [...imageFiles, ...injectedHumanFollowUpFiles],
                    serializeFastAgentMessages([
                      ...bootstrapMessages,
                      ...injectedHumanFollowUpMessages,
                    ]),
                    fallback,
                  );
                  commitTurnImages(fallbackInput.held);
                  openCodeSession.id = undefined;
                  promptForAttempt = fallbackInput.text;
                  imageFilesForAttempt = [];
                  promptKind = 'clean_retry_bootstrap';
                  attemptSessionPath = 'cold_rebuild';
                  diagnostics.recordSessionPath(attemptSessionPath);
                  promptTimeoutMs =
                    FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS;
                  return;
                }
                if (nativeToolInvoked && openCodeSession.id) {
                  promptForAttempt = FAST_AGENT_PROVIDER_RECOVERY_PROMPT;
                  imageFilesForAttempt = [];
                  promptKind = 'side_effect_retry_recovery';
                } else {
                  openCodeSession.id = undefined;
                  promptForAttempt = withTurnImageNotice(
                    serializeFastAgentMessages([
                      ...bootstrapMessages,
                      ...injectedHumanFollowUpMessages,
                    ]),
                  );
                  imageFilesForAttempt = [
                    ...imageFiles,
                    ...injectedHumanFollowUpFiles,
                  ];
                  promptKind = 'clean_retry_bootstrap';
                  attemptSessionPath = 'cold_rebuild';
                  diagnostics.recordSessionPath(attemptSessionPath);
                }
                promptTimeoutMs = FAST_AGENT_INFERENCE_RETRY_ATTEMPT_TIMEOUT_MS;
              },
              deferRetry: deferInferenceRetry,
              signal,
            },
          );
          if (openCodeSession.id) {
            try {
              await persistOpenCodeSession(openCodeSession.id);
            } catch (error) {
              console.error(
                `[Fast Agent] Failed to persist OpenCode session identity: ${formatErrorForLog(error)}`,
              );
            }
          }
          return result;
        } finally {
          unbindAllExecutors();
          unbindMcpExecutor();
          await skillStore.dispose();
        }
      },
    });
    if (toolConfigDisposeState) {
      void promptTextPromise
        .catch(() => undefined)
        .then(() => {
          if (!toolConfigDisposeState.completed) return;
          const pendingState = fastAgentToolConfigStates.get(session.id);
          if (pendingState?.fingerprint !== toolConfigFingerprint) return;
          fastAgentToolConfigStates.set(session.id, {
            fingerprint: toolConfigFingerprint,
            confirmed: true,
          });
        });
    }
    const promptText = await promptTextPromise.finally(() => {
      diagnostics.markInferenceFinished();
    });

    throwIfTurnCancelled();
    if (
      automationLaunchGateRequired &&
      automationLaunchGateState === 'pending'
    ) {
      const findingsReport = resolveTerminalReplyText(promptText).trim();
      await evaluateAutomationLaunchGate(
        findingsReport || 'The session did not produce a findings report.',
      );
    }
    if (automationLaunchGateStopped) {
      closedInstructionVersions.add(currentInstructionVersion);
      diagnostics.recordSilentCompletion();
      await settleDurableTurn();
      await mirrorPendingMessages();
      return '';
    }
    const terminalInstructionVersion =
      completedOpenCodeInstructionVersion ?? currentInstructionVersion;
    if (
      terminalInstructionVersion === currentInstructionVersion &&
      !isInstructionClosed(terminalInstructionVersion)
    ) {
      const message = resolveTerminalReplyText(promptText).trim();
      if (message) {
        const streamedEvent = await takeStreamedReplyEvent();
        await postRecordedSystemCloseout(message, () =>
          postReply(
            { purpose: 'closeout', message },
            false,
            completedOpenCodeMessage,
            terminalInstructionVersion,
            streamedEvent,
          ),
        );
      } else if (!visibleUpdatePosted) {
        if (silentCompletionAllowed()) {
          closedInstructionVersions.add(terminalInstructionVersion);
          diagnostics.recordSilentCompletion();
          console.info(
            `[Fast Agent] Silent completion settled as ignored. conversationId="${canonicalConversationId}" turnId="${turnId}" instructionVersion=${terminalInstructionVersion}`,
          );
        } else {
          const fallback =
            'I didn’t have a response to that. Could you rephrase it or add a bit more detail?';
          await postRecordedSystemCloseout(fallback, () =>
            postReply(
              { purpose: 'closeout', message: fallback },
              false,
              undefined,
              terminalInstructionVersion,
            ),
          );
        }
      } else if (platformEvent && platformEventVisibility === 'required') {
        const fallback = 'I will post updates here as this progresses.';
        await postRecordedSystemCloseout(fallback, () =>
          postReply(
            { purpose: 'closeout', message: fallback },
            false,
            undefined,
            terminalInstructionVersion,
          ),
        );
      }
    }
    await settleDurableTurn();
    await settleFastTurnStatusJudgment(
      session.id,
      turnId,
      Boolean(lastVisibleMessage || visibleUpdatePosted),
    ).catch((error) => {
      console.warn(
        `[sessions] Failed to queue the settled status judgment: ${formatErrorForLog(error)}`,
      );
    });
    if (
      (substantiveHumanInput || steeredHumanRequests.length > 0) &&
      !setupSession &&
      currentSessionPrivacy === 'shared'
    ) {
      void saveFastAgentPostTurnMemory({
        conversationId: session.id,
        turnId,
        userId,
        request: substantiveHumanInput ? question : '',
        steeredRequests: steeredHumanRequests,
        reply: lastVisibleMessage,
        senderDisplayName,
        agentSavedMemory: agentSavedMemoryThisTurn,
      });
    }
    const settledGoal = await getSessionGoalForConversation(session.id);
    if (settledGoal?.status === 'active') {
      const activeGoalTasks = await getActiveFastAgentTasks(session.id);
      if (activeGoalTasks.length > 0) {
        await cancelSessionGoalContinuationWakeups(session.id);
      } else {
        const continuationId = `${turnId}:goal-continuation`;
        const claim = await claimSessionGoalContinuation({
          conversationId: session.id,
          continuationId,
        });
        if (claim.updated) {
          try {
            await ensureSessionGoalContinuationWakeup({
              conversationId: session.id,
              userId,
            });
          } catch (error) {
            await releaseSessionGoalContinuation({
              conversationId: session.id,
              continuationId,
            }).catch(() => undefined);
            console.warn(
              `[Fast Agent] Failed to schedule Session goal continuation: ${formatErrorForLog(error)}`,
            );
          }
        }
      }
    } else {
      await cancelSessionGoalContinuationWakeups(session.id);
    }
    await mirrorPendingMessages();
    await notifyUserAttention();
    return lastVisibleMessage;
  } catch (error) {
    if (error instanceof FastAgentDurableRetryScheduledError) {
      diagnostics.recordFailure('cancelled', error);
      if (canonicalConversationId) {
        fastAgentOpenCodeSessionManager.invalidate(canonicalConversationId);
      }
      throw error;
    }
    const terminalError =
      signal?.aborted && signal.reason instanceof Error ? signal.reason : error;
    const storageFull = isFastAgentStorageFullError(terminalError);
    const storageDiagnostic = storageFull
      ? inspectFastAgentStorageFullError(terminalError)
      : undefined;
    diagnostics.recordFailure(
      signal?.aborted
        ? 'cancelled'
        : storageFull
          ? `local_storage_${storageDiagnostic?.kind ?? 'unknown'}`
          : error instanceof FastAgentInferenceError
            ? error.failure.reason
            : 'unclassified',
      storageDiagnostic
        ? wrapFastAgentStorageFullError(terminalError, storageDiagnostic)
        : terminalError,
    );
    if (signal?.aborted) {
      const shutdownInterrupted =
        terminalError instanceof FastAgentProcessShutdownError;
      const lockOwnershipLost =
        terminalError instanceof FastAgentTurnLockLostError;
      const interruptionReason: FastAgentInterruptionReason =
        shutdownInterrupted
          ? 'api_shutdown'
          : lockOwnershipLost
            ? 'lock_lost'
            : 'turn_aborted';
      const resumable =
        durableTurnReplayable &&
        Boolean(durableAdmission) &&
        (shutdownInterrupted || lockOwnershipLost);
      console.error(
        `[Fast Agent] Turn interrupted (reason=${interruptionReason}, conversation=${canonicalConversationId ?? 'unknown'}, retryNoticeVisible=${Boolean(inferenceRetryReply)}, resumable=${resumable}, error=${formatErrorForLog(terminalError)})`,
      );
      try {
        if (canonicalConversationId) {
          fastAgentOpenCodeSessionManager.invalidate(canonicalConversationId);
        }
        if (resumable && durableAdmission) {
          durableTurnReplayable = false;
          await releaseFastAgentDurableTurnClaim(
            durableAdmission.eventId,
          ).catch((releaseError) => {
            console.warn(
              `[Fast Agent] Failed to release durable turn claim: ${formatErrorForLog(releaseError)}`,
            );
          });
          await adapter.requestDurableResume?.().catch((wakeError) => {
            console.warn(
              `[Fast Agent] Failed to wake durable turn resume: ${formatErrorForLog(wakeError)}`,
            );
          });
        }
        const terminalCloseoutAllowed =
          resumable || !durableAdmission
            ? !resumable
            : await revokeDurableTurnReplay(
                `Turn interrupted without replay (${interruptionReason}).`,
              );
        if (!terminalCloseoutAllowed) {
          // Resumable turns and unrevoked rows fall through to the rethrow
          // below without a user-facing closeout.
        } else if (!lockOwnershipLost && inferenceRetryReply) {
          await replaceInferenceRetryReply(
            {
              purpose: 'closeout',
              message: INTERRUPTED_INFERENCE_RETRY_MESSAGE,
            },
            true,
            undefined,
            interruptionReason,
          );
        } else if (
          lockOwnershipLost &&
          canonicalConversationId &&
          inferenceRetryCanonicalEvent
        ) {
          await markFastAgentInferenceRetryNoticeInterruption(
            canonicalConversationId,
            inferenceRetryCanonicalEvent.eventId,
            'lock_lost',
          ).catch((markError) => {
            console.warn(
              `[Fast Agent] Failed to record lock-lost interruption cause: ${formatErrorForLog(markError)}`,
            );
          });
        }
      } finally {
        if (shutdownInterrupted) {
          markFastAgentShutdownCloseoutSettled(signal);
        }
      }
      throw signal.reason instanceof Error ? signal.reason : error;
    }
    if (error instanceof FastAgentInferenceError) {
      error.earlierModelMayRecover = leftModelOnTemporaryFailure;
      if (!isInstructionClosed()) {
        await restoreSessionModel(error);
      }
    }
    if (
      automationLaunchGateRequired &&
      automationLaunchGateState === 'pending' &&
      platformEvent
    ) {
      throw error;
    }
    if (canonicalConversationId) {
      fastAgentOpenCodeSessionManager.invalidate(canonicalConversationId);
    }
    const terminalInferenceFailure =
      error instanceof FastAgentInferenceError &&
      isTerminalInferenceFailure(error);
    const settlesSetupEvent = requiredSetupEvent && canonicalConversationId;
    if (platformEvent && !terminalInferenceFailure && !settlesSetupEvent) {
      throw error;
    }

    const modelsTried =
      !storageFull && error instanceof FastAgentInferenceError
        ? formatTriedModelsText(triedOrchestrationModels())
        : '';
    const failureSummary = storageFull
      ? formatFastAgentStorageFullMessage(storageDiagnostic?.kind ?? 'unknown')
      : error instanceof FastAgentInferenceError
        ? formatFastAgentInferenceFailure(
            error.failure,
            inferenceRetryAttempted,
            {
              detail: error.detail,
              model: lastResolvedInferenceModel,
              ...(error.failure.reason === 'insufficient_credits'
                ? {
                    providerName: await resolveFastAgentInferenceProviderName(
                      lastResolvedInferenceModel,
                    ),
                  }
                : {}),
            },
          )
        : 'I hit an error while handling that request. Please try again in a moment.';
    const failureMessage = modelsTried
      ? `${failureSummary}\n\n${modelsTried}`
      : failureSummary;
    const message =
      setupSession &&
      !storageFull &&
      error instanceof FastAgentInferenceError &&
      error.failure.reason !== 'content_filter'
        ? `${failureMessage}\n\nCheck the inference provider in Settings > Models, then reply here to continue setup.`
        : failureMessage;
    const repeatedPlatformFailure =
      platformEvent &&
      !requiredSetupEvent &&
      priorAssistantMessage !== undefined &&
      normalizePlatformFailureText(priorAssistantMessage) ===
        normalizePlatformFailureText(message);
    setupTurnFailed = setupSession;
    if (!isInstructionClosed() && !repeatedPlatformFailure) {
      try {
        const reply = { purpose: 'closeout' as const, message };
        await postRecordedSystemCloseout(message, async () => {
          if (
            await replaceInferenceRetryReply(reply, true, () =>
              diagnostics.recordVisibleReply(),
            )
          ) {
            return;
          }
          const posted =
            (await surfaceReplyStream.deliver(reply)) ??
            (await adapter.postReply(reply));
          diagnostics.recordVisibleReply();
          turnVisibleMessages.push(buildAssistantTextMessage(message));
          await persistAssistantReply({
            reply,
            event: allocateCanonicalEvent(
              `assistant:${nextAssistantOrdinal++}`,
            ),
            platformMessageId: posted?.messageId,
          });
        });
        inferenceRetryReply = undefined;
        inferenceRetryMessageIndex = undefined;
        inferenceRetryCanonicalEvent = undefined;
        lastVisibleMessage = message;
        userAttention = {
          ...userAttention,
          presentationKind: 'error',
          message,
        };
        userAttentionReady = true;
      } catch (postError) {
        console.error(
          `[Fast Agent] Failed to post error closeout: ${formatErrorForLog(postError)}`,
        );
      }
    }
    if (canonicalConversationId) {
      try {
        await appendFastAgentVisibleMessages({
          sessionId: canonicalConversationId,
          messages: turnVisibleMessages.slice(mirroredMessageCount),
        });
      } catch (mirrorError) {
        console.error(
          `[Fast Agent] Failed to mirror error closeout: ${formatErrorForLog(mirrorError)}`,
        );
      }
    }
    await settleDurableTurn();
    if (canonicalConversationId) {
      await settleFastTurnStatusJudgment(
        canonicalConversationId,
        turnId,
        Boolean(lastVisibleMessage || visibleUpdatePosted),
      ).catch((error) => {
        console.warn(
          `[sessions] Failed to queue the settled status judgment: ${formatErrorForLog(error)}`,
        );
      });
    }
    await notifyUserAttention();
    return lastVisibleMessage || message;
  } finally {
    if (respondingLeaseRenewalTimer) clearInterval(respondingLeaseRenewalTimer);
    respondingLeaseRenewalTimer = undefined;
    await respondingLeaseRenewal;
    signal?.removeEventListener('abort', stopHumanSteerPolling);
    stopHumanSteerPolling();
    await activeHumanSteerPoll;
    const lockOwnershipLost =
      signal?.aborted && signal.reason instanceof FastAgentTurnLockLostError;
    if (canonicalConversationId && !lockOwnershipLost && !durableTurnDeferred) {
      await setFastSessionResponding(canonicalConversationId, false).catch(
        (error) => {
          console.warn(
            `[sessions] Failed to settle session status: ${formatErrorForLog(error)}`,
          );
        },
      );
      if (inferenceRetryAttempted) {
        await reconcileFastAgentInferenceRetryNotices(
          canonicalConversationId,
          'turn_settled_reconcile',
          {
            ...(durableAdmission
              ? { excludeEventId: durableAdmission.eventId }
              : {}),
            keepHidden:
              setupSession &&
              signal?.reason instanceof FastAgentSessionStoppedError,
          },
        ).catch((error) => {
          console.warn(
            `[Fast Agent] Failed to reconcile settled inference retry notices: ${formatErrorForLog(error)}`,
          );
        });
      }
    }
    dropStreamedReply();
    await finishSurface();
    await replyStream.dispose();
    signal?.removeEventListener('abort', abortActivity);
    unregisterActivity?.();
    diagnostics.finish();
  }
}

export { FAST_AGENT_MODEL_ROLE };
export type { RoutableEnvironment };
