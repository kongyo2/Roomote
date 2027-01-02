import type { Context } from 'hono';

import {
  enqueueTask,
  fastAgentConversationRepository,
  getTaskUrl,
} from '@roomote/cloud-agents/server';
import { and, db, eq, inArray, repositories } from '@roomote/db/server';
import {
  buildFastAgentSessionAttachment,
  getFastAgentParentFromPayload,
  sourceControlProviderDescriptors,
  TaskPayloadKind,
  type FastAgentParent,
  type FastAgentSourceControlSurface,
  type HarnessModelOverrides,
  type TaskLaunchRequest,
  type TaskPayload,
} from '@roomote/types';

import type { Variables } from '../../types';
import type { McpAuth } from '../mcp/middleware';

const SOURCE_CONTROL_PROVIDERS: FastAgentSourceControlSurface[] = [
  'github',
  'gitlab',
  'bitbucket',
  'ado',
  'gitea',
];

export async function handlePrReviewLaunch(
  c: Context<{ Variables: Variables & { mcpAuth: McpAuth } }>,
  auth: { userId: string },
  body: TaskLaunchRequest,
  harnessModelOverrides?: HarnessModelOverrides,
): Promise<Response> {
  const repositoryFullName = body.repo?.trim();
  const prNumber = body.prNumber;

  if (!repositoryFullName || !prNumber) {
    return c.json(
      { error: 'pr-review launches require repo and prNumber.' },
      400,
    );
  }

  const repositoryRows = await db.query.repositories.findMany({
    where: and(
      eq(repositories.fullName, repositoryFullName),
      eq(repositories.isActive, true),
      inArray(repositories.sourceControlProvider, SOURCE_CONTROL_PROVIDERS),
    ),
    columns: { id: true, sourceControlProvider: true, host: true },
  });

  if (repositoryRows.length === 0) {
    return c.json(
      { error: `Repository "${repositoryFullName}" is not connected.` },
      404,
    );
  }
  if (repositoryRows.length > 1) {
    const candidates = repositoryRows
      .map((row) => `${row.sourceControlProvider}:${row.host ?? 'default'}`)
      .join(', ');
    return c.json(
      {
        error: `Repository "${repositoryFullName}" exists on multiple providers or hosts (${candidates}); this review target is ambiguous.`,
      },
      400,
    );
  }

  const repositoryRow = repositoryRows[0]!;
  const provider = repositoryRow.sourceControlProvider as
    | FastAgentSourceControlSurface
    | string;
  if (
    !SOURCE_CONTROL_PROVIDERS.includes(
      provider as FastAgentSourceControlSurface,
    )
  ) {
    return c.json({ error: 'Unsupported source control provider.' }, 400);
  }
  const host =
    repositoryRow.host ??
    sourceControlProviderDescriptors[provider as FastAgentSourceControlSurface]
      .defaultHost;

  const { buildSourceControlFastConversation, buildSourceControlFastDelivery } =
    await import('@roomote/sdk/server');

  const conversation = buildSourceControlFastConversation({
    provider: provider as FastAgentSourceControlSurface,
    host,
    repositoryFullName,
    kind: 'pull',
    number: prNumber,
  });
  const delivery = await buildSourceControlFastDelivery(conversation);
  if (!delivery) {
    return c.json(
      { error: `Repository "${repositoryFullName}" is not connected.` },
      404,
    );
  }

  const target = await delivery.resolveTarget();
  const pullRequest = target.pullRequest;
  if (!pullRequest?.sha) {
    return c.json(
      {
        error: `Pull request #${prNumber} in ${repositoryFullName} could not be resolved.`,
      },
      404,
    );
  }

  let parent: FastAgentParent | null = null;
  if (body.fastConversationId) {
    const record = await fastAgentConversationRepository.findById({
      id: body.fastConversationId,
    });
    if (!record) {
      return c.json({ error: 'The requesting session was not found.' }, 404);
    }
    if (
      record.conversation.surface === 'web' &&
      record.userId !== auth.userId
    ) {
      return c.json(
        { error: 'The requesting session belongs to another user.' },
        403,
      );
    }
    parent = { sessionId: record.id, conversation: record.conversation };
  }

  const payload: TaskPayload<typeof TaskPayloadKind.GithubPrReview> = {
    repo: repositoryFullName,
    sourceControlProvider: provider as FastAgentSourceControlSurface,
    ...(repositoryRow.host ? { sourceControlHost: repositoryRow.host } : {}),
    prNumber,
    prTitle: pullRequest.title ?? `${repositoryFullName}#${prNumber}`,
    prUrl: pullRequest.url,
    headSha: pullRequest.sha,
    ...(target.branch ? { branchName: target.branch } : {}),
    ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}),
    ...(harnessModelOverrides ? { harnessModelOverrides } : {}),
    ...(parent
      ? {
          ...buildFastAgentSessionAttachment(parent),
          fastParentRequestedReview: true,
        }
      : {}),
  };

  const launch = await enqueueTask({
    task: { type: TaskPayloadKind.GithubPrReview, payload },
    initiator: { kind: 'user', userId: auth.userId },
    workflow: 'pr_review',
    surface: provider as FastAgentSourceControlSurface,
    trigger: 'manual',
    prLinkage: {
      provider: provider as FastAgentSourceControlSurface,
      host,
      repositoryId: repositoryRow.id,
      repository: repositoryFullName,
      prNumber,
      prUrl: pullRequest.url,
      prTitle: pullRequest.title ?? null,
      prSha: pullRequest.sha,
    },
  });

  const launchedPayload = launch.payload as {
    fastParentRequestedReview?: boolean;
  } | null;
  const launchedParentSessionId = getFastAgentParentFromPayload(
    launch.payload,
  )?.sessionId;
  const alreadyRunning = Boolean(
    parent &&
    (launchedParentSessionId !== parent.sessionId ||
      launchedPayload?.fastParentRequestedReview !== true),
  );

  return c.json({
    success: true,
    taskId: launch.taskId,
    runId: launch.id,
    taskUrl: getTaskUrl({
      taskId: launch.taskId,
      utm: { source: 'fast', campaign: 'fast.pr_review' },
    }),
    prUrl: pullRequest.url,
    ...(pullRequest.title ? { prTitle: pullRequest.title } : {}),
    ...(alreadyRunning ? { alreadyRunning: true } : {}),
  });
}
