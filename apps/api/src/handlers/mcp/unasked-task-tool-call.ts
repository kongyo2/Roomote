import { fingerprintIntegrationToolCall } from '@roomote/db/server';
import {
  INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
  describeIntegrationToolAutoAbsentDenial,
} from '@roomote/types';

import {
  claimProxyTaskToolCall,
  describeProxyToolApprovalBlock,
} from './tool-approval-enforcement';

const APPROVAL_POLL_MS = 1_500;
const APPROVAL_MAX_WAIT_MS = 12 * 60_000;

type UnaskedTaskToolCallDecision =
  | { allowed: true }
  | { allowed: false; message: string };

export async function decideUnaskedTaskToolCall(input: {
  runId: number | undefined;
  taskId: string | null;
  integrationId: string;
  policyScope?: 'deployment' | 'personal';
  toolName: string;
  args: unknown;
  resolveActingUserId: () => Promise<string | null>;
  endpoint?: { url: string; authorization: string | null };
  signal?: AbortSignal;
  pollMs?: number;
}): Promise<UnaskedTaskToolCallDecision> {
  const refused = {
    allowed: false as const,
    message: describeProxyToolApprovalBlock(input.toolName, 'needs_approval'),
  };
  const { runId, taskId } = input;
  if (runId === undefined || !taskId) return refused;
  const call = {
    taskId,
    integrationId: input.integrationId,
    toolName: input.toolName,
    args: input.args,
  };
  const { getTaskToolApprovalStatus, requestTaskToolApproval } =
    await import('@roomote/sdk/server/task-tool-approvals');
  const proxy = resolveEndpointAccess(input.endpoint);
  const result = await requestTaskToolApproval({
    runId,
    integrationId: input.integrationId,
    toolName: input.toolName,
    nativeRequestId: `proxy:${fingerprintIntegrationToolCall({
      integrationId: input.integrationId,
      toolName: input.toolName,
      args: input.args ?? null,
    })}`,
    args: input.args,
    actingUserId: (await input.resolveActingUserId()) ?? undefined,
    resolveServers: async () => ({
      [input.integrationId]: {
        ...(input.endpoint ? { url: input.endpoint.url, headers: {} } : {}),
        ...(input.policyScope
          ? { toolApprovalPolicyScope: input.policyScope }
          : {}),
      },
    }),
    ...(proxy ? { integrationProxy: proxy } : {}),
  });

  const callerLeft = () => input.signal?.aborted === true;
  const claim = async (): Promise<UnaskedTaskToolCallDecision> => {
    if (callerLeft()) return refused;
    const claimed = await claimProxyTaskToolCall(call).catch(() => false);
    return claimed && !callerLeft() ? { allowed: true } : refused;
  };

  switch (result.outcome) {
    case 'not_required':
      return callerLeft() ? refused : { allowed: true };
    case 'approved':
      return claim();
    case 'denied':
      return {
        allowed: false,
        message: describeIntegrationToolAutoAbsentDenial(result.reason),
      };
    case 'paused':
      return {
        allowed: false,
        message: INTEGRATION_TOOL_AUTO_PAUSED_AGENT_MESSAGE,
      };
    case 'unavailable':
      return {
        allowed: false,
        message:
          'This tool needs approval, and this task has nobody who can approve it; the call was not run.',
      };
    case 'pending':
      break;
  }

  const pollMs = input.pollMs ?? APPROVAL_POLL_MS;
  const deadline = Date.now() + APPROVAL_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    if (callerLeft()) return refused;
    const status = await getTaskToolApprovalStatus({
      runId,
      approvalId: result.approvalId,
    });
    if (status === 'approved') return claim();
    if (status === 'expired') {
      return {
        allowed: false,
        message:
          'The requester did not answer in time; the tool call was not run.',
      };
    }
    if (status !== 'pending') {
      return {
        allowed: false,
        message: 'The requester rejected this tool call.',
      };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return refused;
}

function resolveEndpointAccess(
  endpoint: { url: string; authorization: string | null } | undefined,
): { origin: string; authorization: string } | undefined {
  if (!endpoint?.authorization) return undefined;
  try {
    return {
      origin: new URL(endpoint.url).origin,
      authorization: endpoint.authorization,
    };
  } catch {
    return undefined;
  }
}
