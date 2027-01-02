import { z } from 'zod';

const agentSessionStateSchema = z.enum([
  'pending',
  'thinking',
  'running',
  'completed',
  'errored',
  'paused',
  'awaiting_input',
]);

const agentSessionEventActionSchema = z.enum(['created', 'create', 'prompted']);

const humanToAgentSignalSchema = z.enum(['stop']);

const linearIssueStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
});

const linearIssueProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
});

const linearIssueTeamSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});

const linearIssueSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().optional(),
  url: z.string(),
  branchName: z.string().optional(),
  state: linearIssueStateSchema.optional(),
  priority: z.number().optional(),
  priorityLabel: z.string().optional(),
  project: linearIssueProjectSchema.optional(),
  team: linearIssueTeamSchema.optional(),
});

const linearCommentUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().optional(),
});

const linearCommentSchema = z.object({
  id: z.string(),
  body: z.string(),
  url: z.string().optional(),
  createdAt: z.string().optional(),
  user: linearCommentUserSchema.optional(),
});

const linearUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().optional(),
  avatarUrl: z.string().optional(),
});

const agentGuidanceSchema = z.object({
  system: z.string().optional(),
  instructions: z.string().optional(),
});

const agentSessionSchema = z.object({
  id: z.string(),
  state: agentSessionStateSchema.optional(),
  issue: linearIssueSchema,
  comment: linearCommentSchema.optional(),
  previousComments: z.array(linearCommentSchema).optional(),
  user: linearUserSchema.optional(),
  creator: linearUserSchema.optional(),
  guidance: agentGuidanceSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const webhookAgentActivityContentSchema = z.object({
  type: z.string(),
  body: z.string().optional(),
});

const webhookAgentActivitySchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  agentSessionId: z.string(),
  userId: z.string().optional(),
  content: webhookAgentActivityContentSchema,
  signal: humanToAgentSignalSchema.nullish(),
  signalMetadata: z.record(z.string(), z.unknown()).nullish(),
  ephemeral: z.boolean().optional(),
});

export const agentSessionEventPayloadSchema = z.object({
  type: z.literal('AgentSessionEvent'),
  action: agentSessionEventActionSchema,
  organizationId: z.string(),
  appUserId: z.string(),
  agentSession: agentSessionSchema,
  webhookTimestamp: z.number(),
  webhookId: z.string(),
  agentActivity: webhookAgentActivitySchema.optional(),
});

export function parseAgentSessionEventPayload(
  data: unknown,
):
  | { success: true; data: AgentSessionEventPayload }
  | { success: false; error: string } {
  const result = agentSessionEventPayloadSchema.safeParse(data);

  if (!result.success) {
    return {
      success: false,
      error: result.error.issues
        .map((i: z.ZodIssue) => `${i.path.join('.')}: ${i.message}`)
        .join(', '),
    };
  }

  return { success: true, data: result.data };
}

export type AgentSessionState =
  | 'pending'
  | 'thinking'
  | 'running'
  | 'completed'
  | 'errored'
  | 'paused'
  | 'awaiting_input';

export type AgentSessionEventAction =
  | 'created'
  | 'create'
  | 'prompted';

export type HumanToAgentSignal = 'stop';

export type AgentToHumanSignal =
  | 'select'
  | 'auth';

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string;
  url: string;
  branchName?: string;
  state?: {
    id: string;
    name: string;
    type: string;
  };
  priority?: number;
  priorityLabel?: string;
  project?: {
    id: string;
    name: string;
  };
  team?: {
    id: string;
    key: string;
    name: string;
  };
}

export interface LinearBrainIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  priority: number | null;
  priorityLabel: string | null;
  estimate: number | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  canceledAt: string | null;
  archivedAt: string | null;
  dueDate: string | null;
  state: { name: string; type: string } | null;
  team: { key: string; name: string } | null;
  project: { name: string } | null;
  cycle: { name: string | null; number: number } | null;
  parent: { id: string; identifier: string; title: string } | null;
  creator: { name: string } | null;
  assignee: { name: string } | null;
  labels: string[];
  relationships: Array<{
    type: string;
    direction: 'outbound' | 'inbound';
    issue: { id: string; identifier: string; title: string };
  }>;
  relationshipsTruncated: boolean;
  comments: Array<{
    id: string;
    body: string;
    createdAt: string;
    updatedAt: string;
    author: string | null;
  }>;
}

export interface LinearBrainIssuePage {
  issues: LinearBrainIssue[];
  pageInfo: {
    hasNextPage: boolean;
    endCursor: string | null;
  };
}

export interface LinearComment {
  id: string;
  body: string;
  url?: string;
  createdAt?: string;
  user?: {
    id: string;
    name: string;
    email?: string;
  };
}

export interface LinearUser {
  id: string;
  name: string;
  email?: string;
  avatarUrl?: string;
}

export interface AgentGuidance {
  system?: string;
  instructions?: string;
}

export interface AgentSession {
  id: string;
  state?: AgentSessionState;
  issue: LinearIssue;
  comment?: LinearComment;
  previousComments?: LinearComment[];
  user?: LinearUser;
  creator?: LinearUser;
  guidance?: AgentGuidance;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookAgentActivityContent {
  type: string;
  body?: string;
}

export interface WebhookAgentActivity {
  id: string;
  createdAt: string;
  updatedAt: string;
  agentSessionId: string;
  userId?: string;
  content: WebhookAgentActivityContent;
  signal?: HumanToAgentSignal | null;
  signalMetadata?: Record<string, unknown> | null;
  ephemeral?: boolean;
}

export interface AgentSessionEventPayload {
  type: 'AgentSessionEvent';
  action: AgentSessionEventAction;
  organizationId: string;
  appUserId: string;
  agentSession: AgentSession;
  webhookTimestamp: number;
  webhookId: string;
  agentActivity?: WebhookAgentActivity;
}

export type LinearWebhookPayload = AgentSessionEventPayload;

export type AgentActivityType =
  | 'thought'
  | 'action'
  | 'response'
  | 'error'
  | 'elicitation';

export interface AgentActivity {
  type: AgentActivityType;
  content: string;
  action?: string;
  parameter?: string;
  result?: string;
  metadata?: Record<string, unknown>;
  signal?: AgentToHumanSignal;
  signalMetadata?: Record<string, unknown>;
  ephemeral?: boolean;
}

export interface AgentActivityResult {
  success: boolean;
  activityId?: string;
  error?: string;
}

export interface LinearOAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  scope?: string;
  refresh_token?: string;
}

export interface LinearTokenRefreshResult {
  success: boolean;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: Date;
  error?: string;
}

export interface LinearViewer {
  id: string;
  name: string;
  email?: string;
}

export interface LinearOrganization {
  id: string;
  name: string;
  urlKey: string;
}

export interface LinearSessionMessage {
  sessionId: string;
  organizationId: string;
  action: AgentSessionEventAction;
  payload: AgentSessionEventPayload;
  userId?: string;
  timestamp: number;
}

export interface ActiveLinearTaskRunResult {
  id: number;
  status: string;
  machineId: string | null;
  taskId: string | null;
  linearSessionId: string | null;
  linearOrganizationId: string | null;
  result: unknown;
}

export type AgentSessionPlanStepStatus =
  | 'pending'
  | 'inProgress'
  | 'completed'
  | 'canceled';

export interface AgentSessionPlanStep {
  content: string;
  status: AgentSessionPlanStepStatus;
}

export interface AgentSessionUpdateResult {
  success: boolean;
  error?: string;
}
