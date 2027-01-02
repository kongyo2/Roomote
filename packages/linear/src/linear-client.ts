import { LinearClient as LinearSDK, AgentActivitySignal } from '@linear/sdk';

import type {
  AgentActivity,
  AgentActivityResult,
  AgentSessionPlanStep,
  AgentSessionUpdateResult,
  LinearComment,
  LinearBrainIssuePage,
  LinearOrganization,
  LinearViewer,
} from './types';

export class LinearClient {
  private client: LinearSDK;
  private accessToken: string;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
    this.client = new LinearSDK({ accessToken });
  }

  async getViewer(): Promise<LinearViewer> {
    const viewer = await this.client.viewer;
    return {
      id: viewer.id,
      name: viewer.name,
      email: viewer.email ?? undefined,
    };
  }

  async getOrganization(): Promise<LinearOrganization> {
    const org = await this.client.organization;
    return {
      id: org.id,
      name: org.name,
      urlKey: org.urlKey,
    };
  }

  async listIssuesForBrain(input: {
    first: number;
    after?: string | null;
    orderBy?: 'createdAt' | 'updatedAt';
    createdBefore?: string | null;
    updatedAfter?: string | null;
    updatedBefore?: string | null;
  }): Promise<LinearBrainIssuePage> {
    const query = `
      query BrainIssues(
        $first: Int!
        $after: String
        $filter: IssueFilter
      ) {
        issues(
          first: $first
          after: $after
          orderBy: ${input.orderBy ?? 'updatedAt'}
          includeArchived: true
          filter: $filter
        ) {
          nodes {
            id
            identifier
            title
            description
            url
            priority
            priorityLabel
            estimate
            createdAt
            updatedAt
            startedAt
            completedAt
            canceledAt
            archivedAt
            dueDate
            state { name type }
            team { key name }
            project { name }
            cycle { name number }
            parent { id identifier title }
            creator { name }
            assignee { name }
            labels { nodes { name } }
            relations(first: 20) {
              nodes { type relatedIssue { id identifier title } }
              pageInfo { hasNextPage }
            }
            inverseRelations(first: 20) {
              nodes { type issue { id identifier title } }
              pageInfo { hasNextPage }
            }
            comments(last: 20, orderBy: createdAt) {
              nodes {
                id
                body
                createdAt
                updatedAt
                user { name }
                externalUser { name }
                botActor { name }
              }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `;
    const response = await this.client.client.rawRequest(query, {
      first: Math.max(1, Math.min(input.first, 100)),
      after: input.after ?? null,
      filter:
        input.createdBefore || input.updatedAfter || input.updatedBefore
          ? {
              ...(input.createdBefore
                ? { createdAt: { lte: input.createdBefore } }
                : {}),
              ...(input.updatedAfter || input.updatedBefore
                ? {
                    updatedAt: {
                      ...(input.updatedAfter
                        ? { gte: input.updatedAfter }
                        : {}),
                      ...(input.updatedBefore
                        ? { lte: input.updatedBefore }
                        : {}),
                    },
                  }
                : {}),
            }
          : null,
    });
    const data = response.data as {
      issues?: {
        nodes?: Array<{
          id: string;
          identifier: string;
          title: string;
          description?: string | null;
          url: string;
          priority?: number | null;
          priorityLabel?: string | null;
          estimate?: number | null;
          createdAt: string;
          updatedAt: string;
          startedAt?: string | null;
          completedAt?: string | null;
          canceledAt?: string | null;
          archivedAt?: string | null;
          dueDate?: string | null;
          state?: { name: string; type: string } | null;
          team?: { key: string; name: string } | null;
          project?: { name: string } | null;
          cycle?: { name?: string | null; number: number } | null;
          parent?: {
            id: string;
            identifier: string;
            title: string;
          } | null;
          creator?: { name: string } | null;
          assignee?: { name: string } | null;
          labels?: { nodes?: Array<{ name: string }> };
          relations?: {
            nodes?: Array<{
              type: string;
              relatedIssue: { id: string; identifier: string; title: string };
            }>;
            pageInfo?: { hasNextPage?: boolean };
          };
          inverseRelations?: {
            nodes?: Array<{
              type: string;
              issue: { id: string; identifier: string; title: string };
            }>;
            pageInfo?: { hasNextPage?: boolean };
          };
          comments?: {
            nodes?: Array<{
              id: string;
              body: string;
              createdAt: string;
              updatedAt: string;
              user?: { name: string } | null;
              externalUser?: { name: string } | null;
              botActor?: { name: string } | null;
            }>;
          };
        }>;
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      };
    };
    const connection = data.issues;

    return {
      issues: (connection?.nodes ?? []).map((issue) => ({
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        description: issue.description ?? null,
        url: issue.url,
        priority: issue.priority ?? null,
        priorityLabel: issue.priorityLabel ?? null,
        estimate: issue.estimate ?? null,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        startedAt: issue.startedAt ?? null,
        completedAt: issue.completedAt ?? null,
        canceledAt: issue.canceledAt ?? null,
        archivedAt: issue.archivedAt ?? null,
        dueDate: issue.dueDate ?? null,
        state: issue.state ?? null,
        team: issue.team ?? null,
        project: issue.project ?? null,
        cycle: issue.cycle
          ? { name: issue.cycle.name ?? null, number: issue.cycle.number }
          : null,
        parent: issue.parent ?? null,
        creator: issue.creator ?? null,
        assignee: issue.assignee ?? null,
        labels: (issue.labels?.nodes ?? [])
          .map((label) => label.name)
          .sort((a, b) => a.localeCompare(b)),
        relationships: [
          ...(issue.relations?.nodes ?? []).map((relation) => ({
            type: relation.type,
            direction: 'outbound' as const,
            issue: relation.relatedIssue,
          })),
          ...(issue.inverseRelations?.nodes ?? []).map((relation) => ({
            type: relation.type,
            direction: 'inbound' as const,
            issue: relation.issue,
          })),
        ],
        relationshipsTruncated:
          issue.relations?.pageInfo?.hasNextPage === true ||
          issue.inverseRelations?.pageInfo?.hasNextPage === true,
        comments: (issue.comments?.nodes ?? []).map((comment) => ({
          id: comment.id,
          body: comment.body,
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
          author:
            comment.user?.name ??
            comment.externalUser?.name ??
            comment.botActor?.name ??
            null,
        })),
      })),
      pageInfo: {
        hasNextPage: connection?.pageInfo?.hasNextPage ?? false,
        endCursor: connection?.pageInfo?.endCursor ?? null,
      },
    };
  }

  async emitActivity(
    sessionId: string,
    activity: AgentActivity,
  ): Promise<AgentActivityResult> {
    try {
      let content: Record<string, unknown>;

      if (activity.type === 'action') {
        content = {
          type: 'action',
          action: activity.action ?? 'Processing',
          parameter: activity.parameter ?? activity.content ?? 'request',
          ...(activity.result !== undefined && { result: activity.result }),
        };
      } else {
        content = {
          type: activity.type,
          body: activity.content,
        };
      }

      if (activity.ephemeral !== undefined) {
        content.ephemeral = activity.ephemeral;
      }

      if (activity.metadata) {
        Object.assign(content, activity.metadata);
      }

      let signal: AgentActivitySignal | undefined;
      if (activity.signal === 'select') {
        signal = AgentActivitySignal.Select;
      } else if (activity.signal === 'auth') {
        signal = AgentActivitySignal.Auth;
      }

      const result = await this.client.createAgentActivity({
        agentSessionId: sessionId,
        content,
        ...(signal && { signal }),
        ...(activity.signalMetadata && {
          signalMetadata: activity.signalMetadata,
        }),
      });

      if (result.success) {
        return { success: true };
      }

      return {
        success: false,
        error: 'Failed to emit activity',
      };
    } catch (error) {
      console.error('[LinearClient.emitActivity] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async emitThought(
    sessionId: string,
    content: string,
    ephemeral?: boolean,
  ): Promise<AgentActivityResult> {
    return this.emitActivity(sessionId, {
      type: 'thought',
      content,
      ephemeral,
    });
  }

  async emitAction(
    sessionId: string,
    action: string,
    parameter: string,
    result?: string,
  ): Promise<AgentActivityResult> {
    return this.emitActivity(sessionId, {
      type: 'action',
      content: '',
      action,
      parameter,
      result,
    });
  }

  async emitResponse(
    sessionId: string,
    content: string,
  ): Promise<AgentActivityResult> {
    return this.emitActivity(sessionId, { type: 'response', content });
  }

  async emitError(
    sessionId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): Promise<AgentActivityResult> {
    return this.emitActivity(sessionId, { type: 'error', content, metadata });
  }

  async emitElicitation(
    sessionId: string,
    content: string,
    options?: {
      metadata?: Record<string, unknown>;
      signal?: 'select' | 'auth';
      signalMetadata?: Record<string, unknown>;
    },
  ): Promise<AgentActivityResult> {
    return this.emitActivity(sessionId, {
      type: 'elicitation',
      content,
      metadata: options?.metadata,
      signal: options?.signal,
      signalMetadata: options?.signalMetadata,
    });
  }

  async getAgentSessionIssue(sessionId: string): Promise<{
    id: string;
    identifier: string;
    title: string;
    url: string;
    description?: string;
  } | null> {
    try {
      const session = await this.client.agentSession(sessionId);
      const issue = await session.issue;
      if (!issue) {
        return null;
      }
      return {
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        url: issue.url,
        ...(issue.description ? { description: issue.description } : {}),
      };
    } catch (error) {
      console.error(
        `[LinearClient.getAgentSessionIssue] Failed to load the issue for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  async updateSessionExternalUrl(
    sessionId: string,
    externalUrl: string | null,
  ): Promise<AgentSessionUpdateResult> {
    try {
      const result = await this.client.agentSessionUpdateExternalUrl(
        sessionId,
        { externalLink: externalUrl },
      );

      return { success: result.success };
    } catch (error) {
      console.error('[LinearClient.updateSessionExternalUrl] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async updateSessionExternalUrls(
    sessionId: string,
    externalUrls: Array<{ label: string; url: string }>,
  ): Promise<AgentSessionUpdateResult> {
    try {
      const result = await this.client.updateAgentSession(sessionId, {
        externalUrls,
      } as Parameters<typeof this.client.updateAgentSession>[1]);

      return { success: result.success };
    } catch (error) {
      console.error('[LinearClient.updateSessionExternalUrls] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async updateSessionPlan(
    sessionId: string,
    plan: AgentSessionPlanStep[],
  ): Promise<AgentSessionUpdateResult> {
    try {
      const result = await this.client.updateAgentSession(sessionId, { plan });

      return { success: result.success };
    } catch (error) {
      console.error('[LinearClient.updateSessionPlan] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async getComment(
    commentId: string,
  ): Promise<{ success: boolean; userId?: string; error?: string }> {
    try {
      const comment = await this.client.comment({ id: commentId });
      const user = await comment.user;

      return {
        success: true,
        userId: user?.id,
      };
    } catch (error) {
      console.error('[LinearClient.getComment] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async createIssueComment(
    issueId: string,
    body: string,
  ): Promise<{ success: boolean; commentId?: string; error?: string }> {
    try {
      const comment = await this.client.createComment({
        issueId,
        body,
      });

      if (comment.success) {
        const createdComment = await comment.comment;
        return {
          success: true,
          commentId: createdComment?.id,
        };
      }

      return {
        success: false,
        error: 'Failed to create comment',
      };
    } catch (error) {
      console.error('[LinearClient.createIssueComment] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  get sdk(): LinearSDK {
    return this.client;
  }

  async getIssueComments(issueId: string): Promise<{
    success: boolean;
    comments?: LinearComment[];
    error?: string;
  }> {
    try {
      const MAX_PAGES = 50;
      const allComments: LinearComment[] = [];
      let hasNextPage = true;
      let afterCursor: string | undefined;
      let page = 0;

      while (hasNextPage && page < MAX_PAGES) {
        page++;
        const query = `
          query IssueComments($issueId: String!, $after: String) {
            issue(id: $issueId) {
              comments(first: 100, after: $after, orderBy: createdAt) {
                nodes {
                  id
                  body
                  url
                  createdAt
                  user {
                    id
                    name
                    email
                  }
                  externalUser {
                    name
                  }
                  botActor {
                    name
                  }
                }
                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        `;

        const response = await this.client.client.rawRequest(query, {
          issueId,
          after: afterCursor,
        });

        const data = response.data as {
          issue?: {
            comments?: {
              nodes?: Array<{
                id: string;
                body: string;
                url?: string;
                createdAt: string;
                user?: { id: string; name: string; email?: string };
                externalUser?: { name: string };
                botActor?: { name: string };
              }>;
              pageInfo?: {
                hasNextPage: boolean;
                endCursor?: string;
              };
            };
          };
        };

        const nodes = data?.issue?.comments?.nodes ?? [];

        for (const node of nodes) {
          let user: LinearComment['user'];

          if (node.user) {
            user = {
              id: node.user.id,
              name: node.user.name,
              email: node.user.email,
            };
          } else if (node.externalUser) {
            user = {
              id: `external:${node.id}`,
              name: node.externalUser.name,
            };
          } else if (node.botActor) {
            user = {
              id: `bot:${node.id}`,
              name: node.botActor.name,
            };
          }

          allComments.push({
            id: node.id,
            body: node.body,
            url: node.url,
            createdAt: node.createdAt,
            user,
          });
        }

        hasNextPage = data?.issue?.comments?.pageInfo?.hasNextPage ?? false;
        afterCursor = data?.issue?.comments?.pageInfo?.endCursor ?? undefined;
      }

      return { success: true, comments: allComments };
    } catch (error) {
      console.error('[LinearClient.getIssueComments] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async getIssueRepositorySuggestions(
    issueId: string,
    candidateRepositories: Array<{ name: string; url: string }>,
  ): Promise<{
    success: boolean;
    suggestions?: Array<{ name: string; url: string }>;
    error?: string;
  }> {
    if (candidateRepositories.length === 0) {
      return {
        success: true,
        suggestions: [],
      };
    }

    try {
      const query = `
        query IssueRepositorySuggestions($issueId: String!, $candidateRepositories: [CandidateRepository!]!) {
          issueRepositorySuggestions(issueId: $issueId, candidateRepositories: $candidateRepositories) {
            suggestions {
              name
              url
            }
          }
        }
      `;

      const response = await this.client.client.rawRequest(query, {
        issueId,
        candidateRepositories,
      });

      const data = response.data as {
        issueRepositorySuggestions?: {
          suggestions?: Array<{ name: string; url: string }>;
        };
      };

      const suggestions = data?.issueRepositorySuggestions?.suggestions ?? [];

      return {
        success: true,
        suggestions,
      };
    } catch (error) {
      console.error(
        '[LinearClient.getIssueRepositorySuggestions] Error:',
        error,
      );
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }
}

export function createLinearClient(accessToken: string): LinearClient {
  return new LinearClient(accessToken);
}
