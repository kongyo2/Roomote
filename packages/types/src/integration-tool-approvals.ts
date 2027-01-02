import { z } from 'zod';
import { getIntegrationMcpToolAliases } from './mcp-tool-policy';

import {
  extractVisibleAcpPromptText,
  isSystemInjectedAcpPromptText,
  normalizeTranscriptUserText,
} from './acp';

export const INTEGRATION_TOOL_POLICY_MODES = [
  'allow',
  'always_allow',
  'ask',
  'reject',
] as const;
export type IntegrationToolPolicyMode =
  (typeof INTEGRATION_TOOL_POLICY_MODES)[number];
export const integrationToolPolicyModeSchema = z.enum(
  INTEGRATION_TOOL_POLICY_MODES,
);

export interface IntegrationToolPolicyMetadata {
  policyId: string;
  integrationId: string;
  toolName: string;
  mode: IntegrationToolPolicyMode;
  updatedAt: string;
  createdAt: string;
}

export const INTEGRATION_TOOL_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'consumed',
  'cancelled',
  'auto_approved',
  'auto_rejected',
] as const;
export type IntegrationToolApprovalStatus =
  (typeof INTEGRATION_TOOL_APPROVAL_STATUSES)[number];

export interface IntegrationToolApprovalMetadata {
  approvalId: string;
  integrationId: string;
  toolName: string;
  argsSummary: unknown;
  status: IntegrationToolApprovalStatus;
  taskId: string | null;
  autoEvaluation?: IntegrationToolAutoEvaluation;
  expiresAt: string;
  createdAt: string;
}

export const INTEGRATION_TOOL_AUTO_MODES = ['off', 'on'] as const;
export type IntegrationToolAutoMode =
  (typeof INTEGRATION_TOOL_AUTO_MODES)[number];
export const INTEGRATION_TOOL_AUTO_POLICY_MAX_LENGTH = 4_000;

export interface IntegrationToolAutoSettings {
  mode: IntegrationToolAutoMode;
  policy: string;
}

export const integrationToolAutoSettingsSchema = z.object({
  mode: z.preprocess(
    (value) => (value === 'shadow' ? 'off' : value),
    z.enum(INTEGRATION_TOOL_AUTO_MODES),
  ),
  policy: z.string().max(INTEGRATION_TOOL_AUTO_POLICY_MAX_LENGTH),
});

export function describeIntegrationToolAutoAbsentDenial(
  reason: string,
): string {
  return `Auto mode blocked this tool call because ${reason} and the session owner was away. The call was not run. Continue without it and tell the owner what was skipped; they can ask for it again while they are in the session and approve it when asked.`;
}

export const INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE =
  'Auto approvals are paused for this session because calls cannot be checked right now, so this call was not run. Stop here: do not retry it or call other tools. The session owner has been told; when they reply, tools will ask them before running.';

export interface IntegrationToolAutoEvaluation {
  recommendation: 'approve' | 'ask';
  answers?: Record<string, number>;
  unavailable?: 'no_model' | 'error';
  reason?: string;
  evaluatedAt: string;
}

export const INTEGRATION_TOOL_SESSION_OVERRIDE_MODES = [
  'allow',
  'ask',
] as const;
export type IntegrationToolSessionOverrideMode =
  (typeof INTEGRATION_TOOL_SESSION_OVERRIDE_MODES)[number];

export interface IntegrationToolSessionOverrideMetadata {
  integrationId: string;
  toolName: string;
  mode: IntegrationToolSessionOverrideMode;
}

export interface IntegrationToolApprovals {
  pending: IntegrationToolApprovalMetadata[];
}

export const integrationToolApprovalDecisionSchema = z.object({
  approvalId: z.guid(),
  decision: z.enum(['approved', 'approved_for_session', 'rejected']),
});
export type IntegrationToolApprovalDecision = z.infer<
  typeof integrationToolApprovalDecisionSchema
>;

export function buildIntegrationToolApprovalCallback(
  approvalId: string,
  decision: IntegrationToolApprovalDecision['decision'],
): string {
  const code = { approved: 'o', approved_for_session: 's', rejected: 'd' }[
    decision
  ];
  return `ita:${approvalId}:${code}`;
}

export function parseIntegrationToolApprovalCallback(
  value?: string,
): IntegrationToolApprovalDecision | null {
  const match =
    /^ita:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([osd])$/iu.exec(
      value ?? '',
    );
  if (!match) return null;
  return {
    approvalId: match[1]!,
    decision: (
      { o: 'approved', s: 'approved_for_session', d: 'rejected' } as const
    )[match[2]!.toLowerCase() as 'o' | 's' | 'd'],
  };
}

export function integrationToolApprovalButtons(approvalId: string) {
  return [
    [
      {
        text: 'Allow once',
        callbackData: buildIntegrationToolApprovalCallback(
          approvalId,
          'approved',
        ),
      },
      {
        text: 'Allow for session',
        callbackData: buildIntegrationToolApprovalCallback(
          approvalId,
          'approved_for_session',
        ),
      },
      {
        text: 'Deny',
        callbackData: buildIntegrationToolApprovalCallback(
          approvalId,
          'rejected',
        ),
      },
    ],
  ];
}

export function integrationToolApprovalMessage(
  approval: IntegrationToolApprovalMetadata,
): string {
  const summary = JSON.stringify(approval.argsSummary);
  return `Approval needed: ${approval.integrationId} / ${approval.toolName}${summary && summary !== '{}' && summary !== 'null' ? `\nArguments (redacted): ${summary.slice(0, 1200)}${summary.length > 1200 ? '…' : ''}` : ''}`;
}

export const INTEGRATION_TOOL_APPROVAL_SLACK_ACTION_ID =
  'integration_tool_approval';

export function integrationToolApprovalSlackBlocks(
  approval: IntegrationToolApprovalMetadata,
) {
  return [
    { type: 'markdown', text: integrationToolApprovalMessage(approval) },
    {
      type: 'actions',
      elements: integrationToolApprovalButtons(approval.approvalId)[0]!.map(
        (button) => ({
          type: 'button',
          text: { type: 'plain_text', text: button.text },
          action_id: INTEGRATION_TOOL_APPROVAL_SLACK_ACTION_ID,
          value: button.callbackData,
        }),
      ),
    },
  ];
}

export const integrationToolPolicyUpsertSchema = z.object({
  integrationId: z.string().min(1).max(200),
  toolName: z.string().min(1).max(200),
  mode: integrationToolPolicyModeSchema,
});
export type IntegrationToolPolicyUpsert = z.infer<
  typeof integrationToolPolicyUpsertSchema
>;

export const integrationToolPoliciesUpsertSchema = z.object({
  integrationId: z.string().min(1).max(200),
  toolNames: z.array(z.string().min(1).max(200)).min(1).max(500),
  mode: integrationToolPolicyModeSchema,
});
export type IntegrationToolPoliciesUpsert = z.infer<
  typeof integrationToolPoliciesUpsertSchema
>;

const INTEGRATION_TOOL_POLICY_MODE_STRICTNESS: Record<
  IntegrationToolPolicyMode,
  number
> = { always_allow: 0, allow: 0, ask: 1, reject: 2 };

function resolveStricterIntegrationToolPolicyMode(
  deploymentMode: IntegrationToolPolicyMode | undefined,
  userMode: IntegrationToolPolicyMode | undefined,
): IntegrationToolPolicyMode | undefined {
  if (!deploymentMode) return userMode;
  if (!userMode) return deploymentMode;
  return INTEGRATION_TOOL_POLICY_MODE_STRICTNESS[userMode] >
    INTEGRATION_TOOL_POLICY_MODE_STRICTNESS[deploymentMode]
    ? userMode
    : deploymentMode;
}

export type IntegrationToolPolicyScope = 'deployment' | 'personal';

type IntegrationToolPolicyEntry = Pick<
  IntegrationToolPolicyMetadata,
  'integrationId' | 'toolName' | 'mode'
>;

export function expandRenamedIntegrationToolPolicies<
  T extends IntegrationToolPolicyEntry,
>(policies: readonly T[]): T[] {
  const expanded = new Map<string, T>();
  for (const policy of policies) {
    for (const toolName of getIntegrationMcpToolAliases(
      policy.integrationId,
      policy.toolName,
    )) {
      const key = integrationToolPolicyKey(policy.integrationId, toolName);
      const previous = expanded.get(key);
      if (
        !previous ||
        INTEGRATION_TOOL_POLICY_MODE_STRICTNESS[policy.mode] >
          INTEGRATION_TOOL_POLICY_MODE_STRICTNESS[previous.mode]
      ) {
        expanded.set(key, { ...policy, toolName });
      }
    }
  }
  return [...expanded.values()];
}

export function resolveGoverningIntegrationToolPolicies<
  T extends IntegrationToolPolicyEntry,
>(input: {
  deploymentPolicies: T[];
  userPolicies: T[];
  scopeOf: (integrationId: string) => IntegrationToolPolicyScope | undefined;
}): T[] {
  const governing = new Map<string, T>();
  for (const [layer, policies] of [
    ['deployment', input.deploymentPolicies],
    ['personal', input.userPolicies],
  ] as const) {
    for (const policy of policies) {
      if ((input.scopeOf(policy.integrationId) ?? layer) !== layer) continue;
      const key = integrationToolPolicyKey(
        policy.integrationId,
        policy.toolName,
      );
      const mode = resolveStricterIntegrationToolPolicyMode(
        governing.get(key)?.mode,
        policy.mode,
      );
      if (mode === policy.mode) governing.set(key, policy);
    }
  }
  return [...governing.values()];
}

export function resolveEffectiveIntegrationToolMode(input: {
  policyMode: IntegrationToolPolicyMode | undefined;
  sessionOverrideMode: IntegrationToolSessionOverrideMode | undefined;
}): IntegrationToolPolicyMode {
  if (input.policyMode === 'reject') return 'reject';
  return input.sessionOverrideMode ?? input.policyMode ?? 'allow';
}

export function integrationToolModeIsAutoAssessed(input: {
  policyMode: IntegrationToolPolicyMode | undefined;
  sessionOverrideMode: IntegrationToolSessionOverrideMode | undefined;
}): boolean {
  return (
    input.policyMode === undefined && input.sessionOverrideMode === undefined
  );
}

export const INTEGRATION_TOOL_FAST_CONVERSATION_HEADER =
  'x-roomote-fast-conversation-id';

export const INTEGRATION_TOOL_USER_REQUEST_MAX_CHARS = 20_000;

function hasRequestEnvelope(text: string): boolean {
  const start = text.indexOf('<request>');
  return start !== -1 && text.includes('</request>', start);
}

export function toIntegrationToolUserRequest(
  promptText: string | null | undefined,
): string | undefined {
  if (!promptText) return undefined;
  const visible = normalizeTranscriptUserText(
    isSystemInjectedAcpPromptText(promptText) || hasRequestEnvelope(promptText)
      ? extractVisibleAcpPromptText(promptText)
      : promptText,
  )?.trim();
  return visible
    ? visible.slice(0, INTEGRATION_TOOL_USER_REQUEST_MAX_CHARS)
    : undefined;
}

export function integrationToolPolicyKey(
  integrationId: string,
  toolName: string,
): string {
  return JSON.stringify([integrationId, toolName]);
}

export interface TaskIntegrationToolApprovals {
  permission: Record<string, 'allow' | 'ask' | 'deny'>;
  tools: Record<string, { integrationId: string; toolName: string }>;
  autoServers: string[];
}

function openCodeMcpToolKey(serverName: string, toolName: string): string {
  const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${sanitize(serverName)}_${sanitize(toolName)}`;
}

export function compileTaskIntegrationToolApprovals(input: {
  serverNames: string[];
  policies: IntegrationToolPolicyEntry[];
  sessionOverrides: IntegrationToolSessionOverrideMetadata[];
  autoOn?: boolean;
}): TaskIntegrationToolApprovals {
  const mounted = new Set(input.serverNames);
  const policyModes = new Map(
    input.policies.map((policy) => [
      integrationToolPolicyKey(policy.integrationId, policy.toolName),
      policy.mode,
    ]),
  );
  const overrideModes = new Map(
    input.sessionOverrides.map((override) => [
      integrationToolPolicyKey(override.integrationId, override.toolName),
      override.mode,
    ]),
  );
  const result: TaskIntegrationToolApprovals = {
    permission: {},
    tools: {},
    autoServers: [],
  };
  if (input.autoOn) {
    for (const serverName of input.serverNames) {
      result.permission[`${openCodeMcpToolKey(serverName, '')}*`] = 'ask';
      result.autoServers.push(serverName);
    }
  }
  const ambiguous = new Set<string>();
  for (const { integrationId, toolName } of [
    ...input.policies,
    ...input.sessionOverrides,
  ]) {
    if (!mounted.has(integrationId)) continue;
    const policyKey = integrationToolPolicyKey(integrationId, toolName);
    const policyMode = policyModes.get(policyKey);
    const mode = resolveEffectiveIntegrationToolMode({
      policyMode,
      sessionOverrideMode: overrideModes.get(policyKey),
    });
    const action =
      mode === 'reject'
        ? 'deny'
        : mode === 'ask' || policyMode === 'ask'
          ? 'ask'
          :
            input.autoOn
            ?
              'allow'
            : undefined;
    if (!action) continue;
    const key = openCodeMcpToolKey(integrationId, toolName);
    const known = result.tools[key];
    if (
      known &&
      (known.integrationId !== integrationId || known.toolName !== toolName)
    ) {
      ambiguous.add(key);
    }
    result.tools[key] = { integrationId, toolName };
    if (result.permission[key] !== 'deny') result.permission[key] = action;
  }
  for (const key of ambiguous) {
    result.permission[key] = 'deny';
    delete result.tools[key];
  }
  return result;
}
