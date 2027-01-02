import {
  claimTaskIntegrationToolCall,
  db,
  findLatestFastConversationUserRequest,
  findLatestTaskUserRequest,
  fingerprintIntegrationToolCall,
  getSessionForFastConversation,
  getSessionForTask,
  listIntegrationToolPolicies,
  listIntegrationToolSessionOverrides,
  listIntegrationToolUserPolicies,
} from '@roomote/db/server';
import {
  INTEGRATION_TOOL_FAST_CONVERSATION_HEADER,
  integrationToolModeIsAutoAssessed,
  resolveEffectiveIntegrationToolMode,
  resolveGoverningIntegrationToolPolicies,
  type IntegrationToolPolicyMode,
} from '@roomote/types';
import {
  recordIntegrationToolShadowEvaluationInBackground,
  resolveIntegrationToolAutoState,
} from '@roomote/cloud-agents/server/integration-tool-auto-evaluation';

export type ProxyToolApprovalBlock = 'reject' | 'needs_approval' | 'allow';

export type ProxyToolApprovals = {
  blocks: Map<string, ProxyToolApprovalBlock>;
  defaultBlock?: 'needs_approval';
  shadowDefaultTools: boolean;
  sessionId?: string;
};

export async function resolveProxyToolApprovalBlocks(input: {
  integrationId: string;
  policyScope?: 'deployment' | 'personal';
  tokenType: 'run' | 'auth';
  resolveActingUserId: () => Promise<string | null>;
  resolveTaskId?: () => Promise<string | null>;
  requestHeaders?: Headers;
}): Promise<ProxyToolApprovals> {
  const blocks = new Map<string, ProxyToolApprovalBlock>();
  const result: ProxyToolApprovals = { blocks, shadowDefaultTools: false };
  const taskId =
    input.tokenType === 'run' ? await input.resolveTaskId?.() : null;
  const fastConversationId =
    input.tokenType === 'auth' && input.requestHeaders
      ? readFastConversationIdHeader(input.requestHeaders)
      : null;
  const session = taskId
    ? await getSessionForTask(db, taskId)
    : fastConversationId
      ? await getSessionForFastConversation(db, fastConversationId)
      : null;
  if (session) result.sessionId = session.id;
  const autoState = await resolveIntegrationToolAutoState({
    sessionId: session?.id,
  });
  result.shadowDefaultTools = autoState.mode === 'shadow';
  if (autoState.mode === 'on' && input.tokenType === 'run') {
    result.defaultBlock = 'needs_approval';
  }
  const actingUserId =
    input.policyScope === 'deployment'
      ? null
      : await input.resolveActingUserId();
  const [deploymentPolicies, userPolicies] = await Promise.all([
    input.policyScope === 'personal'
      ? Promise.resolve([])
      : listIntegrationToolPolicies(),
    actingUserId
      ? listIntegrationToolUserPolicies(actingUserId)
      : Promise.resolve([]),
  ]);
  const governing = resolveGoverningIntegrationToolPolicies({
    deploymentPolicies,
    userPolicies,
    scopeOf: () => input.policyScope,
  });
  const policyModes = new Map<string, IntegrationToolPolicyMode>();
  for (const { integrationId, toolName, mode } of governing) {
    if (integrationId === input.integrationId) policyModes.set(toolName, mode);
  }
  const overrideModes = new Map<string, 'allow' | 'ask'>();
  if (input.tokenType === 'run') {
    const overrides = session
      ? await listIntegrationToolSessionOverrides(session.id)
      : [];
    for (const { integrationId, toolName, mode } of overrides) {
      if (integrationId === input.integrationId) {
        overrideModes.set(toolName, mode);
      }
    }
  }
  for (const toolName of new Set([
    ...policyModes.keys(),
    ...overrideModes.keys(),
  ])) {
    const mode = resolveEffectiveIntegrationToolMode({
      policyMode: policyModes.get(toolName),
      sessionOverrideMode: overrideModes.get(toolName),
    });
    if (mode === 'reject') {
      blocks.set(toolName, 'reject');
    } else if (mode === 'ask' && input.tokenType === 'run') {
      blocks.set(toolName, 'needs_approval');
    } else if (
      result.defaultBlock &&
      !integrationToolModeIsAutoAssessed({
        policyMode: policyModes.get(toolName),
        sessionOverrideMode: overrideModes.get(toolName),
      })
    ) {
      blocks.set(toolName, 'allow');
    }
  }
  return result;
}

export function resolveProxyToolApprovalBlock(
  approvals: ProxyToolApprovals,
  toolName: string,
): ProxyToolApprovalBlock | 'allow' | undefined {
  return approvals.blocks.get(toolName) ?? approvals.defaultBlock;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readFastConversationIdHeader(headers: Headers): string | null {
  const value = headers.get(INTEGRATION_TOOL_FAST_CONVERSATION_HEADER)?.trim();
  return value && UUID_PATTERN.test(value) ? value : null;
}

export function shadowProxyToolCall(
  approvals: ProxyToolApprovals,
  input: {
    integrationId: string;
    toolName: string;
    args: unknown;
    userId: string | null;
    taskId: string | null;
    fastConversationId?: string | null;
  },
): void {
  if (!approvals.shadowDefaultTools || approvals.blocks.has(input.toolName)) {
    return;
  }
  const { fastConversationId, ...call } = input;
  const { taskId, userId } = call;
  const resolveUserRequest = taskId
    ? () => findLatestTaskUserRequest(taskId)
    : fastConversationId && userId
      ? () =>
          findLatestFastConversationUserRequest({
            conversationId: fastConversationId,
            userId,
          })
      : undefined;
  recordIntegrationToolShadowEvaluationInBackground({
    ...call,
    sessionId: approvals.sessionId,
    ...(resolveUserRequest ? { resolveUserRequest } : {}),
  });
}

export async function claimProxyTaskToolCall(input: {
  taskId: string | null;
  integrationId: string;
  toolName: string;
  args: unknown;
}): Promise<boolean> {
  if (!input.taskId) return false;
  return claimTaskIntegrationToolCall({
    taskId: input.taskId,
    argsFingerprint: fingerprintIntegrationToolCall({
      integrationId: input.integrationId,
      toolName: input.toolName,
      args: input.args ?? null,
    }),
  });
}

export function describeProxyToolApprovalBlock(
  toolName: string,
  block: ProxyToolApprovalBlock,
): string {
  return block === 'reject'
    ? `Tool "${toolName}" is disabled by a tool approval policy.`
    : block === 'needs_approval'
      ? `Tool "${toolName}" needs approval before it runs, and this call has not been approved.`
      : `Tool "${toolName}" is allowed.`;
}
