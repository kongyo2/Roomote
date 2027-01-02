import { createHash } from 'node:crypto';

import type { PermissionRuleset } from '@opencode-ai/sdk/v2/client';
import {
  and,
  claimAutoApprovedIntegrationToolApproval,
  db,
  eq,
  expireIntegrationToolApproval,
  fingerprintIntegrationToolCall,
  getIntegrationToolApproval,
  getSessionForFastConversation,
  insertAutoApprovedIntegrationToolApproval,
  insertAutoRejectedIntegrationToolApproval,
  insertIntegrationToolApproval,
  isIntegrationToolAutoSuspendedForSession,
  listIntegrationToolPolicies,
  hasRejectedIntegrationToolInSession,
  listRecentIntegrationToolApprovalOutcomes,
  listIntegrationToolSessionOverrides,
  listIntegrationToolUserPolicies,
  markIntegrationToolApprovalConsumed,
  sessionTasks,
  suspendIntegrationToolAutoForSession,
} from '@roomote/db/server';
import { isSessionUserPresent } from '@roomote/redis';
import {
  INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
  describeIntegrationToolAutoAbsentDenial,
  integrationToolModeIsAutoAssessed,
  integrationToolPolicyKey,
  resolveEffectiveIntegrationToolMode,
  resolveGoverningIntegrationToolPolicies,
  redactIntegrationToolArgs,
  type FastAgentSurface,
  type IntegrationToolApprovalMetadata,
  type IntegrationToolAutoEvaluation,
  type IntegrationToolPolicyMetadata,
  type IntegrationToolSessionOverrideMetadata,
} from '@roomote/types';

import {
  describeIntegrationToolAutoDeny,
  resolveIntegrationToolAutoDecision,
  resolveIntegrationToolAutoState,
  type IntegrationToolAutoOwner,
  type IntegrationToolAutoSessionContext,
  type IntegrationToolAutoToolResult,
} from '../integration-tool-auto-evaluation';
import type { FastAgentIntegration } from './fast-agent-integration-broker';
import { buildFastAgentCodeModeServerNames } from './fast-agent-tool-policy';

const INTEGRATION_TOOL_APPROVAL_POLL_MS = 1_500;

type CardDecision = 'approved' | 'rejected' | 'expired' | 'invalid' | 'aborted';
const SESSION_PRESENCE_LOOKUP_TIMEOUT_MS = 2_000;
const SESSION_PRESENCE_RECHECK_MS = 11_000;

async function isFastAgentLaunchedTask(
  sessionId: string,
  taskId: string,
): Promise<boolean> {
  const [association] = await db
    .select({ taskId: sessionTasks.taskId })
    .from(sessionTasks)
    .where(
      and(
        eq(sessionTasks.sessionId, sessionId),
        eq(sessionTasks.taskId, taskId),
        eq(sessionTasks.origin, 'fast_delegation'),
      ),
    )
    .limit(1);
  return association !== undefined;
}

type FastAgentApprovalChatSurface = Extract<
  FastAgentSurface,
  'slack' | 'discord' | 'teams' | 'telegram'
>;

export function isFastAgentApprovalChatSurface(
  surface: FastAgentSurface,
): surface is FastAgentApprovalChatSurface {
  return (
    surface === 'slack' ||
    surface === 'discord' ||
    surface === 'teams' ||
    surface === 'telegram'
  );
}

export function codeModeToolKey(serverName: string, toolName: string) {
  return `${serverName}_${toolName}`;
}

type MountedIntegrationTool = {
  integrationId: string;
  toolName: string;
  serverName: string;
  key: string;
  description?: string;
};

function listMountedIntegrationTools(
  integrations: FastAgentIntegration[],
): MountedIntegrationTool[] {
  const serverNames = buildFastAgentCodeModeServerNames(
    integrations.map((integration) => integration.id),
  );
  return integrations.flatMap((integration) => {
    const serverName = serverNames.get(integration.id)!;
    return integration.tools.map((tool) => ({
      integrationId: integration.id,
      toolName: tool.name,
      serverName,
      key: codeModeToolKey(serverName, tool.name),
      description: tool.description,
    }));
  });
}

export function buildIntegrationToolApprovalRules(
  integrations: FastAgentIntegration[],
  policies: IntegrationToolPolicyMetadata[],
  sessionOverrides: IntegrationToolSessionOverrideMetadata[] = [],
  options: {
    autoOn?: boolean;
    autoToolKeys?: Set<string>;
  } = {},
): PermissionRuleset {
  const modeByTool = new Map(
    policies.map((policy) => [
      integrationToolPolicyKey(policy.integrationId, policy.toolName),
      policy.mode,
    ]),
  );
  const overrideByTool = new Map(
    sessionOverrides.map((override) => [
      integrationToolPolicyKey(override.integrationId, override.toolName),
      override.mode,
    ]),
  );
  const actionByKey = new Map<string, 'ask' | 'deny'>();
  for (const tool of listMountedIntegrationTools(integrations)) {
    const key = integrationToolPolicyKey(tool.integrationId, tool.toolName);
    const policyMode = modeByTool.get(key);
    const mode = resolveEffectiveIntegrationToolMode({
      policyMode,
      sessionOverrideMode: overrideByTool.get(key),
    });
    const sessionOverrideMode = overrideByTool.get(key);
    const autoAssessed =
      options.autoOn === true &&
      integrationToolModeIsAutoAssessed({ policyMode, sessionOverrideMode });
    if (mode === 'reject') {
      actionByKey.set(tool.key, 'deny');
    } else if (
      (mode === 'ask' ||
        (mode === 'allow' && policyMode === 'ask') ||
        autoAssessed) &&
      actionByKey.get(tool.key) !== 'deny'
    ) {
      actionByKey.set(tool.key, 'ask');
      if (autoAssessed) options.autoToolKeys?.add(key);
    }
  }
  const rules: PermissionRuleset = [...actionByKey].map(
    ([permission, action]) => ({ permission, pattern: '*', action }),
  );
  return rules;
}

export function integrationToolApprovalRulesToConfig(
  rules: PermissionRuleset,
): Record<string, 'ask' | 'deny'> {
  return Object.fromEntries(
    rules.map((rule) => [rule.permission, rule.action]),
  ) as Record<string, 'ask' | 'deny'>;
}

export function shouldDisposeInstanceForToolConfig(input: {
  recordedHash: string | null | undefined;
  currentHash: string | null;
}): boolean {
  if (input.recordedHash === undefined) return false;
  return input.recordedHash !== input.currentHash;
}

export function hashIntegrationToolApprovalRules(
  rules: PermissionRuleset,
): string {
  const canonical = [...rules]
    .map((rule) => `${rule.permission}:${rule.pattern}:${rule.action}`)
    .sort();
  return createHash('sha256').update(canonical.join('\n')).digest('hex');
}

type FastAgentToolApprovalAsk = {
  requestId: string;
  sessionId: string;
  permission: string;
  messageId?: string;
  callId?: string;
};

type FastAgentToolApprovalHelpers = {
  fetchCallArgs: (input: {
    sessionId: string;
    messageId?: string;
    callId?: string;
  }) => Promise<
    | {
        input?: unknown;
        toolCalls?: Array<{
          tool?: unknown;
          input?: unknown;
          status?: unknown;
        }>;
        readContent?: string;
      }
    | undefined
  >;
  reply: (
    requestId: string,
    response: 'once' | 'reject',
    message?: string,
  ) => Promise<void>;
};

function isOpenChildCall(entry: { status?: unknown }): boolean {
  return entry.status !== 'completed' && entry.status !== 'error';
}

export function extractApprovalCallArgs(
  recovered:
    | {
        input?: unknown;
        toolCalls?: Array<{
          tool?: unknown;
          input?: unknown;
          status?: unknown;
        }>;
      }
    | undefined,
  tool: { serverName: string; toolName: string },
): { args: unknown; concurrent?: number } | { candidates: unknown[] } {
  if (!recovered) return { args: undefined };
  const dottedChildName = `${tool.serverName}.${tool.toolName}`;
  const matches = (recovered.toolCalls ?? []).filter(
    (entry) => entry.tool === dottedChildName,
  );
  if (matches.length === 0) return { args: recovered.input };
  const open = matches.filter(isOpenChildCall);
  const candidates = open.length > 0 ? open : matches.slice(-1);
  const distinct = new Map<string, unknown>();
  for (const entry of candidates) {
    distinct.set(JSON.stringify(entry.input ?? null), entry.input);
  }
  return distinct.size === 1
    ? {
        args: candidates[0]!.input,
        ...(candidates.length > 1 ? { concurrent: candidates.length } : {}),
      }
    : { candidates: [...distinct.values()] };
}

export async function resolveFastAgentToolApprovalRules(input: {
  integrations: FastAgentIntegration[];
  sessionId?: string;
  ownerUserId?: string;
}): Promise<
  | {
      rules: PermissionRuleset;
      hash: string;
      autoToolKeys: Set<string>;
    }
  | undefined
> {
  const [policies, userPolicies, sessionOverrides, autoState] =
    await Promise.all([
      listIntegrationToolPolicies(),
      input.ownerUserId
        ? listIntegrationToolUserPolicies(input.ownerUserId)
        : Promise.resolve([]),
      input.sessionId
        ? listIntegrationToolSessionOverrides(input.sessionId)
        : Promise.resolve([]),
      resolveIntegrationToolAutoState({ sessionId: input.sessionId }),
    ]);
  const governing = resolveGoverningIntegrationToolPolicies({
    deploymentPolicies: policies,
    userPolicies,
    scopeOf: (integrationId) =>
      input.integrations.find((integration) => integration.id === integrationId)
        ?.toolApprovalPolicyScope,
  });
  const autoToolKeys = new Set<string>();
  const rules = buildIntegrationToolApprovalRules(
    input.integrations,
    governing,
    sessionOverrides,
    { autoOn: autoState.mode === 'on', autoToolKeys },
  );
  return { rules, hash: hashIntegrationToolApprovalRules(rules), autoToolKeys };
}

export async function resolveFastAgentToolApprovalSession(
  fastConversationId: string,
  actingUserId: string,
): Promise<{
  sessionId: string;
  ownerUserId: string | undefined;
  deciderUserId: string;
}> {
  const session = await getSessionForFastConversation(db, fastConversationId);
  const ownerUserId = session?.ownerUserId ?? undefined;
  return {
    sessionId: session?.id ?? fastConversationId,
    ownerUserId,
    deciderUserId: ownerUserId ?? actingUserId,
  };
}

export function createFastAgentToolApprovalBridge(input: {
  sessionId: string;
  userId: string;
  surface: FastAgentSurface;
  integrations: FastAgentIntegration[];
  autoToolKeys?: Set<string>;
  resolveUserRequest?: () => string | undefined | Promise<string | undefined>;
  resolveSessionUserMessages?: () => string[] | Promise<string[]>;
  resolveAgentMessageRepliedTo?: () => Promise<string | undefined>;
  resolveRecentToolResults?: () => Promise<IntegrationToolAutoToolResult[]>;
  resolveSessionOwner?: () => Promise<IntegrationToolAutoOwner | undefined>;
  notify?: (approval: IntegrationToolApprovalMetadata) => Promise<void>;
  onAutoSuspended?: (tool: {
    integrationId: string;
    integrationName: string;
    toolName: string;
  }) => Promise<void>;
  signal?: AbortSignal;
}) {
  type ToolIdentity = MountedIntegrationTool;
  const toolsByKey = new Map<string, ToolIdentity[]>();
  const toolByDottedName = new Map<string, ToolIdentity>();
  for (const tool of listMountedIntegrationTools(input.integrations)) {
    toolsByKey.set(tool.key, [...(toolsByKey.get(tool.key) ?? []), tool]);
    toolByDottedName.set(`${tool.serverName}.${tool.toolName}`, tool);
  }
  const handledRequestIds = new Set<string>();
  const notifiedApprovalIds = new Set<string>();
  const sharedAssessments = new Map<
    string,
    ReturnType<typeof resolveIntegrationToolAutoDecision>
  >();
  const batchCards = new Map<string, Promise<CardDecision>>();

  const awaitCardDecision = async (card: {
    tool: MountedIntegrationTool;
    nativeRequestId: string;
    argsFingerprint: string;
    argsSummary: unknown;
    autoEvaluation?: IntegrationToolAutoEvaluation;
  }): Promise<CardDecision> => {
    const approval = await insertIntegrationToolApproval(
      { sessionId: input.sessionId, userId: input.userId },
      {
        integrationId: card.tool.integrationId,
        toolName: card.tool.toolName,
        nativeRequestId: card.nativeRequestId,
        argsFingerprint: card.argsFingerprint,
        argsSummary: card.argsSummary,
        ...(card.autoEvaluation ? { autoEvaluation: card.autoEvaluation } : {}),
      },
    );
    if (input.notify && !notifiedApprovalIds.has(approval.approvalId)) {
      notifiedApprovalIds.add(approval.approvalId);
      await input.notify(approval);
    }
    const deadline = Date.parse(approval.expiresAt);
    for (;;) {
      if (input.signal?.aborted) return 'aborted';
      const row = await getIntegrationToolApproval(approval.approvalId);
      if (!row || row.status === 'rejected' || row.status === 'cancelled') {
        return 'rejected';
      }
      if (row.status === 'expired') return 'expired';
      if (row.status === 'approved') {
        const consumed = await markIntegrationToolApprovalConsumed({
          approvalId: approval.approvalId,
          requesterUserId: input.userId,
        });
        return consumed ? 'approved' : 'invalid';
      }
      if (Date.now() >= deadline) {
        await expireIntegrationToolApproval(approval.approvalId);
        return 'expired';
      }
      await new Promise((resolve) =>
        setTimeout(resolve, INTEGRATION_TOOL_APPROVAL_POLL_MS),
      );
    }
  };
  let autoSuspendedThisTurn = false;

  const ownerIsPresent = async (): Promise<boolean> => {
    if (isFastAgentApprovalChatSurface(input.surface)) return true;
    if (await lookUpOwnerPresence()) return true;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, SESSION_PRESENCE_RECHECK_MS);
      timer.unref?.();
    });
    return lookUpOwnerPresence();
  };
  const lookUpOwnerPresence = async (): Promise<boolean> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        isSessionUserPresent({
          sessionId: input.sessionId,
          userId: input.userId,
        }),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => {
            console.warn(
              `[Fast Agent] Presence lookup timed out for Session ${input.sessionId}; asking defensively.`,
            );
            resolve(true);
          }, SESSION_PRESENCE_LOOKUP_TIMEOUT_MS);
          timeout.unref?.();
        }),
      ]);
    } catch (error) {
      console.warn(
        `[Fast Agent] Presence lookup failed for Session ${input.sessionId}; asking defensively: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };

  const flattenDottedChildName = (dotted: string) => {
    const boundary = dotted.indexOf('.');
    return boundary === -1
      ? dotted
      : `${dotted.slice(0, boundary)}_${dotted.slice(boundary + 1)}`;
  };

  const resolveToolForAsk = (
    permission: string,
    recovered:
      | {
          input?: unknown;
          toolCalls?: Array<{
            tool?: unknown;
            input?: unknown;
            status?: unknown;
          }>;
        }
      | undefined,
  ):
    | {
        tool: ToolIdentity;
        args: unknown;
        parallel?: unknown[];
        concurrent?: boolean;
      }
    | { unresolved: 'identity' } => {
    const candidates = toolsByKey.get(permission) ?? [];
    if (candidates.length === 1) {
      const tool = candidates[0]!;
      const call = extractApprovalCallArgs(recovered, tool);
      return 'candidates' in call
        ? {
            tool,
            args: call.candidates,
            parallel: call.candidates,
          }
        : {
            tool,
            args: call.args,
            ...(call.concurrent ? { concurrent: true } : {}),
          };
    }
    const matchingChildren = (recovered?.toolCalls ?? []).filter(
      (entry) =>
        typeof entry.tool === 'string' &&
        flattenDottedChildName(entry.tool) === permission &&
        isOpenChildCall(entry),
    );
    if (matchingChildren.length === 1) {
      const child = matchingChildren[0]!;
      const tool = toolByDottedName.get(child.tool as string);
      if (tool) return { tool, args: child.input };
    }
    return { unresolved: 'identity' };
  };

  const handleAsk = (
    ask: FastAgentToolApprovalAsk,
    helpers: FastAgentToolApprovalHelpers,
  ): void => {
    if (handledRequestIds.has(ask.requestId)) return;
    handledRequestIds.add(ask.requestId);
    void (async () => {
      const recovered = await helpers
        .fetchCallArgs({
          sessionId: ask.sessionId,
          ...(ask.messageId ? { messageId: ask.messageId } : {}),
          ...(ask.callId ? { callId: ask.callId } : {}),
        })
        .catch(() => undefined);
      const resolution = resolveToolForAsk(ask.permission, recovered);
      if ('unresolved' in resolution) {
        console.warn(
          `[Fast Agent] Tool approval ask ${ask.requestId} for ${ask.permission} has an ambiguous tool identity; failing closed.`,
        );
        await helpers
          .reply(
            ask.requestId,
            'reject',
            'The approval identity of this tool call is ambiguous; the call was not run.',
          )
          .catch(() => undefined);
        return;
      }
      const { tool, args, parallel, concurrent } = resolution;
      if (autoSuspendedThisTurn) {
        await helpers
          .reply(
            ask.requestId,
            'reject',
            INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
          )
          .catch(() => undefined);
        return;
      }
      const argsSummary = redactIntegrationToolArgs(args ?? null);
      const argsFingerprint = fingerprintIntegrationToolCall({
        integrationId: tool.integrationId,
        toolName: tool.toolName,
        args: args ?? null,
      });
      const sessionOverrides = await listIntegrationToolSessionOverrides(
        input.sessionId,
      );
      const overrideForSession = sessionOverrides.find(
        (override) =>
          override.integrationId === tool.integrationId &&
          override.toolName === tool.toolName,
      )?.mode;
      const allowedForSession = overrideForSession === 'allow';
      const autoCandidate =
        !overrideForSession &&
        input.autoToolKeys?.has(
          integrationToolPolicyKey(tool.integrationId, tool.toolName),
        ) === true;
      const autoSuspended =
        autoCandidate &&
        (await isIntegrationToolAutoSuspendedForSession(input.sessionId));
      if (
        autoSuspended &&
        (await resolveIntegrationToolAutoState({ sessionId: input.sessionId }))
          .mode !== 'on'
      ) {
        await helpers.reply(ask.requestId, 'once');
        return;
      }
      const autoAssessed = autoCandidate && !autoSuspended;
      const [
        recentUserMessages,
        explicitApprovalOutcomes,
        agentMessage,
        toolRejectedInSession,
        recentToolResults,
        owner,
      ] = autoAssessed
        ? await Promise.all([
            input.resolveSessionUserMessages?.() ?? [],
            listRecentIntegrationToolApprovalOutcomes({
              sessionId: input.sessionId,
              userId: input.userId,
            }).catch(() => []),
            input.resolveAgentMessageRepliedTo?.().catch(() => undefined),
            hasRejectedIntegrationToolInSession({
              sessionId: input.sessionId,
              userId: input.userId,
              integrationId: tool.integrationId,
              toolName: tool.toolName,
            }).catch(() => true),
            input.resolveRecentToolResults?.().catch(() => []),
            input.resolveSessionOwner?.().catch(() => undefined),
          ])
        : [[], [], undefined, false, undefined, undefined];
      const sessionContext: IntegrationToolAutoSessionContext | undefined =
        autoAssessed
          ? {
              ...(owner ? { owner } : {}),
              recentUserMessages,
              explicitApprovalOutcomes,
              ...(agentMessage ? { agentMessageRepliedTo: agentMessage } : {}),
              ...(toolRejectedInSession ? { toolRejectedInSession } : {}),
              ...(recentToolResults ? { recentToolResults } : {}),
            }
          : undefined;
      const assess = async (callArgs: unknown) =>
        resolveIntegrationToolAutoDecision({
          integrationId: tool.integrationId,
          toolName: tool.toolName,
          toolDescription: tool.description,
          args: callArgs,
          userRequest: await input.resolveUserRequest?.(),
          sessionContext,
          readContent: recovered?.readContent,
          isSessionLaunchedTask: (taskId) =>
            isFastAgentLaunchedTask(input.sessionId, taskId),
          userId: input.userId,
          sessionId: input.sessionId,
        }).catch(() => ({
          action: 'ask' as const,
          mode: 'on' as const,
          evaluation: {
            recommendation: 'ask' as const,
            unavailable: 'error' as const,
            evaluatedAt: new Date().toISOString(),
          },
        }));
      const assessShared = (callArgs: unknown) => {
        const key = JSON.stringify([
          ask.callId ?? ask.requestId,
          tool.integrationId,
          tool.toolName,
          callArgs ?? null,
        ]);
        let assessment = sharedAssessments.get(key);
        if (!assessment) {
          assessment = assess(callArgs);
          sharedAssessments.set(key, assessment);
          void assessment.finally(() => sharedAssessments.delete(key));
        }
        return assessment;
      };
      let auto: Awaited<ReturnType<typeof assess>> | undefined;
      if (autoAssessed && parallel) {
        const results = await Promise.all(parallel.map(assessShared));
        auto =
          results.find((result) => result.mode === 'off') ??
          results.find(
            (result) => result.mode === 'on' && result.evaluation.unavailable,
          ) ??
          results.find((result) => result.action !== 'approve') ??
          results[0];
      } else if (autoAssessed) {
        auto = await assessShared(args);
      }
      if (auto?.mode === 'off') {
        await helpers.reply(ask.requestId, 'once');
        return;
      }
      if (auto?.evaluation.unavailable) {
        const firstToPause = !autoSuspendedThisTurn;
        autoSuspendedThisTurn = true;
        await suspendIntegrationToolAutoForSession(input.sessionId);
        await insertAutoRejectedIntegrationToolApproval(
          { sessionId: input.sessionId, userId: input.userId },
          {
            integrationId: tool.integrationId,
            toolName: tool.toolName,
            nativeRequestId: ask.requestId,
            argsFingerprint,
            argsSummary,
            autoEvaluation: auto.evaluation,
          },
        );
        await helpers
          .reply(
            ask.requestId,
            'reject',
            INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
          )
          .catch(() => undefined);
        if (!firstToPause) return;
        await input
          .onAutoSuspended?.({
            integrationId: tool.integrationId,
            integrationName:
              input.integrations.find(
                (integration) => integration.id === tool.integrationId,
              )?.name ?? tool.integrationId,
            toolName: tool.toolName,
          })
          .catch((error: unknown) => {
            console.warn(
              `[Fast Agent] Could not post the Auto pause notice for session ${input.sessionId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        return;
      }
      if (
        auto?.mode === 'on' &&
        auto.action === 'approve' &&
        !toolRejectedInSession &&
        (await hasRejectedIntegrationToolInSession({
          sessionId: input.sessionId,
          userId: input.userId,
          integrationId: tool.integrationId,
          toolName: tool.toolName,
        }).catch(() => true))
      ) {
        auto = {
          ...auto,
          action: 'ask',
          evaluation: {
            ...auto.evaluation,
            recommendation: 'ask',
            reason: 'the session owner rejected a call to this tool',
          },
        };
      }
      if (auto?.action === 'ask' && !(await ownerIsPresent())) {
        await insertAutoRejectedIntegrationToolApproval(
          { sessionId: input.sessionId, userId: input.userId },
          {
            integrationId: tool.integrationId,
            toolName: tool.toolName,
            nativeRequestId: ask.requestId,
            argsFingerprint,
            argsSummary,
            autoEvaluation: auto.evaluation,
          },
        );
        await helpers
          .reply(
            ask.requestId,
            'reject',
            describeIntegrationToolAutoAbsentDenial(
              describeIntegrationToolAutoDeny(auto.evaluation),
            ),
          )
          .catch(() => undefined);
        return;
      }
      if (allowedForSession || auto?.action === 'approve') {
        const reservation = await insertAutoApprovedIntegrationToolApproval(
          { sessionId: input.sessionId, userId: input.userId },
          {
            integrationId: tool.integrationId,
            toolName: tool.toolName,
            nativeRequestId: ask.requestId,
            argsFingerprint,
            argsSummary,
            ...(auto?.action === 'approve'
              ? { decidedBy: 'model' as const, autoEvaluation: auto.evaluation }
              : {}),
          },
        );
        const guardRejection =
          !allowedForSession &&
          auto?.action === 'approve' &&
          !toolRejectedInSession;
        const claimed = await claimAutoApprovedIntegrationToolApproval({
          approvalId: reservation.approvalId,
          requesterUserId: input.userId,
          ...(guardRejection
            ? {
                unlessToolRejected: {
                  sessionId: input.sessionId,
                  integrationId: tool.integrationId,
                  toolName: tool.toolName,
                },
              }
            : {}),
        });
        if (!claimed) {
          await helpers
            .reply(
              ask.requestId,
              'reject',
              guardRejection
                ? 'The call was not run: tool approvals were disabled, or the session owner just rejected a call to this tool. Ask them before trying it again.'
                : 'Tool approvals were disabled; the call was not run.',
            )
            .catch(() => undefined);
          return;
        }
        await helpers.reply(ask.requestId, 'once');
        return;
      }
      const card = {
        tool,
        nativeRequestId: ask.requestId,
        argsFingerprint,
        argsSummary,
        ...(auto?.action === 'ask' ? { autoEvaluation: auto.evaluation } : {}),
      };
      let decision: CardDecision;
      if (parallel || concurrent) {
        const batchKey = JSON.stringify([
          ask.callId ?? ask.requestId,
          tool.integrationId,
          tool.toolName,
          parallel ?? [args ?? null],
        ]);
        let shared = batchCards.get(batchKey);
        if (!shared) {
          shared = awaitCardDecision(card);
          batchCards.set(batchKey, shared);
          void shared.finally(() => batchCards.delete(batchKey));
        }
        decision = await shared;
      } else {
        decision = await awaitCardDecision(card);
      }
      if (decision === 'aborted') return;
      if (decision === 'approved') {
        await helpers.reply(ask.requestId, 'once', undefined);
        return;
      }
      await helpers
        .reply(
          ask.requestId,
          'reject',
          decision === 'expired'
            ? 'The requester did not answer in time; the tool call was not run.'
            : decision === 'invalid'
              ? 'The approval for this tool call is no longer valid.'
              : 'The requester rejected this tool call.',
        )
        .catch(() => undefined);
    })().catch((error) => {
      console.warn(
        `[Fast Agent] Tool approval bridge failed for ${ask.permission}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      void helpers
        .reply(
          ask.requestId,
          'reject',
          'The approval for this tool call could not be completed.',
        )
        .catch(() => undefined);
    });
  };

  return { handleAsk };
}
