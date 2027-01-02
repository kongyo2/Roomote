import { randomUUID } from 'node:crypto';

import {
  createFastAgentTaskLauncher,
  type LaunchFastAgentTask,
} from '@roomote/cloud-agents/server';
import { asc, db, eq, users } from '@roomote/db/server';
import type { LinearClient } from '@roomote/linear';
import {
  resolveFastAgentLaunchWorkspace,
  buildFastAgentChildTaskMetadata,
  TaskPayloadKind,
  type FastAgentConversation,
} from '@roomote/types';

const LINEAR_MCP_URL = 'https://mcp.linear.app/mcp';

export type LinearFastConversation = Extract<
  FastAgentConversation,
  { surface: 'linear' }
>;

export function buildLinearFastConversation(input: {
  organizationId: string;
  agentSessionId: string;
}): LinearFastConversation {
  return {
    surface: 'linear',
    workspaceId: input.organizationId,
    conversationId: input.agentSessionId,
    replyTarget: { channelId: input.agentSessionId },
  };
}

export async function resolveLinearFastSessionClient(
  organizationId: string,
): Promise<LinearClient | null> {
  const [
    { findLinearDeploymentMcpConnectionByIdentity },
    { getValidAccessToken },
    { createLinearClient },
  ] = await Promise.all([
    import('./mcp/linear-connections'),
    import('./mcp/data'),
    import('@roomote/linear'),
  ]);
  const connection = await findLinearDeploymentMcpConnectionByIdentity({
    linearOrganizationId: organizationId,
  });
  if (!connection) {
    return null;
  }
  const accessToken = await getValidAccessToken(connection.id, LINEAR_MCP_URL);
  return accessToken ? createLinearClient(accessToken) : null;
}

export async function resolveLinearAutomationLaunchUserId(): Promise<
  string | null
> {
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'admin'))
    .orderBy(asc(users.createdAt))
    .limit(1);
  return admin?.id ?? null;
}

type LinearAgentSessionIssue = NonNullable<
  Awaited<ReturnType<LinearClient['getAgentSessionIssue']>>
>;

export function createFastAgentLinearTaskLauncher(params: {
  userId: string;
  conversation: LinearFastConversation;
  resolveIssue: () => Promise<LinearAgentSessionIssue | null>;
}): LaunchFastAgentTask {
  const agentSessionId = params.conversation.replyTarget.channelId;
  let issuePromise: Promise<LinearAgentSessionIssue | null> | undefined;
  const loadIssue = () => (issuePromise ??= params.resolveIssue());

  return async (input) => {
    const issue = await loadIssue();
    const launch = createFastAgentTaskLauncher({
      userId: params.userId,
      surface: 'linear',
      taskUrlCampaign: 'fast-delegation',
      channels: {
        linearSessionId: agentSessionId,
        linearOrganizationId: params.conversation.workspaceId,
        ...(issue ? { linearIssueId: issue.id } : {}),
      },
      buildTask: ({
        prompt,
        environmentId,
        model,
        reasoningEffort,
        parentSessionId,
      }) => ({
        type: TaskPayloadKind.StandardTask,
        payload: {
          ...resolveFastAgentLaunchWorkspace(environmentId),
          description: prompt,
          ...(issue
            ? {
                linkedWorkItems: [
                  {
                    provider: 'linear' as const,
                    identifier: issue.identifier,
                    url: issue.url,
                    title: issue.title,
                  },
                ],
              }
            : {}),
          ...buildFastAgentChildTaskMetadata({
            sessionId: parentSessionId,
            conversation: params.conversation,
          }),
          ...(model
            ? { harnessModelOverrides: { 'opencode-server': model } }
            : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
        },
      }),
    });
    return launch(input);
  };
}

export function buildLinearFastReplyMessageId(): string {
  return `linear-response:${randomUUID()}`;
}
