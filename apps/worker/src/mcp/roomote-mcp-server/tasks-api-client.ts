import {
  buildApiHeaders,
  fetchWithTimeout,
  parseApiError,
} from './api-client.js';
import type {
  AutomationWorkItemDisposition,
  SourceControlProvider,
  SuggestionCategory,
  SuggestionPriority,
  WorkspaceReadiness,
  RoomoteSearchSessionsResponse,
  RoomoteSessionMessagesResponse,
  RoomoteSessionSummary,
  RoomoteStartSessionResponse,
  RoomoteRelayUpdatesResponse,
  RoomoteMessageAttachment,
} from '@roomote/types';
import type {
  RoomoteConfig,
  DescribeVideoResponse,
  TaskSearchResponse,
  TaskSummaryResponse,
  TaskComputeLogsResponse,
  TaskMessagesResponse,
  CancelTaskResponse,
  StopTaskResponse,
  UpdateTaskModelSelectionResponse,
  SendMessageResponse,
  ListTaskModelsResponse,
  CreateEnvironmentResponse,
  UpdateEnvironmentResponse,
  RecordVerificationResponse,
  SubmitAutomationWorkItemsResponse,
  SubmitTaskSuggestionsResponse,
  SourceControlPullRequestReadResponse,
  SourceControlPullRequestResponse,
  SourceControlIssueResponse,
} from './types.js';

async function apiFetch<T>(
  config: RoomoteConfig,
  path: string,
  options: RequestInit = {},
  errorPrefix: string,
): Promise<T> {
  const response = await fetchWithTimeout(
    `${config.platformApiUrl}${path}`,
    {
      ...options,
      headers: buildApiHeaders(config, {
        ...(options.headers as Record<string, string> | undefined),
      }),
    },
    { label: errorPrefix },
  );

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(`${errorPrefix}: ${response.status} ${error}`);
  }

  return (await response.json()) as T;
}

export async function startSession(
  config: RoomoteConfig,
  message: string,
  attachments?: RoomoteMessageAttachment[],
): Promise<RoomoteStartSessionResponse> {
  return apiFetch(
    config,
    '/api/mcp/sessions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, attachments }),
    },
    'Failed to start session',
  );
}

export async function searchSessions(
  config: RoomoteConfig,
  params: {
    query?: string;
    status?: string;
    limit?: number;
    cursor?: string;
  },
): Promise<RoomoteSearchSessionsResponse> {
  const qs = buildSearchParams(params);
  return apiFetch(
    config,
    `/api/mcp/sessions${qs}`,
    {},
    'Failed to search sessions',
  );
}

export async function getSessionSummary(
  config: RoomoteConfig,
  sessionId: string,
): Promise<RoomoteSessionSummary> {
  return apiFetch(
    config,
    `/api/mcp/sessions/${encodeURIComponent(sessionId)}/summary`,
    {},
    'Failed to get session summary',
  );
}

export async function getSessionMessages(
  config: RoomoteConfig,
  sessionId: string,
  limit?: number,
): Promise<RoomoteSessionMessagesResponse> {
  const qs = buildSearchParams({ limit });
  return apiFetch(
    config,
    `/api/mcp/sessions/${encodeURIComponent(sessionId)}/messages${qs}`,
    {},
    'Failed to get session messages',
  );
}

export async function getSessionUpdates(
  config: RoomoteConfig,
  sessionId: string,
  params: { limit?: number; cursor?: string },
): Promise<RoomoteRelayUpdatesResponse> {
  const qs = buildSearchParams(params);
  return apiFetch(
    config,
    `/api/mcp/sessions/${encodeURIComponent(sessionId)}/updates${qs}`,
    {},
    'Failed to get session updates',
  );
}

export async function sendMessageToSession(
  config: RoomoteConfig,
  sessionId: string,
  message: string,
  attachments?: RoomoteMessageAttachment[],
): Promise<SendMessageResponse> {
  return apiFetch(
    config,
    `/api/mcp/sessions/${encodeURIComponent(sessionId)}/send_message`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, attachments }),
    },
    'Failed to send session message',
  );
}

function buildSearchParams(
  params: Record<string, string | number | undefined>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) searchParams.set(key, String(value));
  }
  const qs = searchParams.toString();
  return qs ? `?${qs}` : '';
}

export async function searchTasks(
  config: RoomoteConfig,
  params: {
    query?: string;
    pullRequest?: string;
    status?: string;
    limit?: number;
    cursor?: string;
  },
): Promise<TaskSearchResponse> {
  const qs = buildSearchParams(params);
  return apiFetch(config, `/api/mcp/tasks${qs}`, {}, 'Failed to search tasks');
}

export async function listTaskModels(
  config: RoomoteConfig,
): Promise<ListTaskModelsResponse> {
  return apiFetch(
    config,
    '/api/mcp/tasks/models',
    {},
    'Failed to list task models',
  );
}

export async function getTaskSummary(
  config: RoomoteConfig,
  taskId: string,
): Promise<TaskSummaryResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/summary`,
    {},
    'Failed to get task summary',
  );
}

export async function recordAutomationResult(
  config: RoomoteConfig,
  taskId: string,
  params: {
    content: string;
    dedupeKey: string;
    resultKind?: 'outcome' | 'input_request';
  },
): Promise<{ recorded: boolean }> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/automation_result`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to record automation result',
  );
}

export async function describeVideo(
  config: RoomoteConfig,
  taskId: string,
  params: {
    videoBytes: string;
    mimeType: string;
    userTextContext?: string;
  },
): Promise<DescribeVideoResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/describe_video`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to describe video',
  );
}

export async function getTaskComputeLogs(
  config: RoomoteConfig,
  taskId: string,
): Promise<TaskComputeLogsResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/compute_logs`,
    {},
    'Failed to get task compute logs',
  );
}

export async function getTaskMessages(
  config: RoomoteConfig,
  taskId: string,
  params?: { limit?: number; order?: 'asc' | 'desc' },
): Promise<TaskMessagesResponse> {
  const qs = buildSearchParams({
    limit: params?.limit,
    order: params?.order,
  });
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/messages${qs}`,
    {},
    'Failed to get task messages',
  );
}

export async function getTaskUpdates(
  config: RoomoteConfig,
  taskId: string,
  params: { limit?: number; cursor?: string },
): Promise<RoomoteRelayUpdatesResponse> {
  const qs = buildSearchParams(params);
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/updates${qs}`,
    {},
    'Failed to get task updates',
  );
}

export async function cancelTask(
  config: RoomoteConfig,
  taskId: string,
): Promise<CancelTaskResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/cancel`,
    { method: 'POST' },
    'Failed to cancel task',
  );
}

export async function updateTaskModelSelection(
  config: RoomoteConfig,
  taskId: string,
  params: {
    role: string;
    model?: string | null;
    reasoningEffort?: string | null;
  },
): Promise<UpdateTaskModelSelectionResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/model_selection`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to update task model selection',
  );
}

export async function stopTask(
  config: RoomoteConfig,
  taskId: string,
): Promise<StopTaskResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/stop`,
    { method: 'POST' },
    'Failed to stop task',
  );
}

export async function sendMessageToTask(
  config: RoomoteConfig,
  taskId: string,
  params: {
    message: string;
    images?: string[];
    attachments?: RoomoteMessageAttachment[];
    senderMode?: 'authenticated_user' | 'linked_review_handoff';
  },
): Promise<SendMessageResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/send_message`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to send message',
  );
}

export async function manageSourceControl(
  config: RoomoteConfig,
  taskId: string,
  params: {
    action: 'create_or_update_pull_request';
    repositoryFullName: string;
    sourceBranch: string;
    targetBranch?: string;
    title: string;
    body: string;
    prAttribution?: string;
    labels?: string[];
    assignees?: string[];
    sourceControlProvider?: SourceControlProvider;
  },
): Promise<SourceControlPullRequestResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/source_control`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to manage source control',
  );
}

export async function readSourceControl(
  config: RoomoteConfig,
  taskId: string,
  params: {
    action:
      | 'get_pull_request'
      | 'list_pull_request_comments'
      | 'list_pull_requests';
    repositoryFullName: string;
    prNumber?: number;
    state?: 'open';
    limit?: number;
    sourceControlProvider?: SourceControlProvider;
  },
): Promise<SourceControlPullRequestReadResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/source_control`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to read source control state',
  );
}

export async function writeSourceControl(
  config: RoomoteConfig,
  taskId: string,
  params: {
    action:
      | 'close_pull_request'
      | 'update_pull_request'
      | 'reopen_pull_request'
      | 'reply_to_pull_request_comment'
      | 'create_pull_request_comment'
      | 'create_pull_request_review_comment'
      | 'resolve_pull_request_thread'
      | 'request_pull_request_reviewers'
      | 'submit_pull_request_review'
      | 'dismiss_pull_request_review'
      | 'update_pull_request_comment';
    repositoryFullName: string;
    prNumber: number;
    threadId?: string;
    commentId?: string;
    reviewId?: string;
    targetBranch?: string;
    title?: string;
    body?: string;
    draft?: boolean;
    resolved?: boolean;
    reviewEvent?: 'approve' | 'request_changes' | 'comment';
    reviewers?: string[];
    teamReviewers?: string[];
    path?: string;
    line?: number;
    side?: 'LEFT' | 'RIGHT';
    startLine?: number;
    startSide?: 'LEFT' | 'RIGHT';
    sourceControlProvider?: SourceControlProvider;
  },
): Promise<SourceControlPullRequestReadResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/source_control`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to write source control state',
  );
}

export async function manageSourceControlIssue(
  config: RoomoteConfig,
  taskId: string,
  params: {
    action: 'get_issue' | 'list_issue_comments' | 'create_issue_comment';
    repositoryFullName: string;
    issueNumber: number;
    body?: string;
    sourceControlProvider?: SourceControlProvider;
  },
): Promise<SourceControlIssueResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/source_control`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to manage source control issue',
  );
}

export type TaskSuggestionInput = {
  title: string;
  brief: string;
  category?: SuggestionCategory;
  priority?: SuggestionPriority;
  investigationContext?: string;
  targetRepositoryFullName?: string;
  targetEnvironmentId?: string;
  workspaceReadiness?: WorkspaceReadiness;
  readinessMessage?: string;
};

export async function submitTaskSuggestions(
  config: RoomoteConfig,
  taskId: string,
  params: {
    suggestions: TaskSuggestionInput[];
    delivery?: 'current_thread';
    submissionKey?: string;
  },
): Promise<SubmitTaskSuggestionsResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/task_suggestions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to submit task suggestions',
  );
}

export async function submitAutomationWorkItems(
  config: RoomoteConfig,
  taskId: string,
  params: {
    workItems: Array<{
      title: string;
      brief: string;
      category?: SuggestionCategory;
      priority?: SuggestionPriority;
      actionKind: string;
      disposition: AutomationWorkItemDisposition;
      investigationContext?: string;
      executionPrompt?: string;
      fingerprint?: string;
      targetRepositoryFullName?: string;
      targetEnvironmentId?: string;
      workspaceReadiness?: WorkspaceReadiness;
      readinessMessage?: string;
    }>;
  },
): Promise<SubmitAutomationWorkItemsResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/automation_work_items`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to submit automation work items',
  );
}

export async function steerMessageToTask(
  config: RoomoteConfig,
  taskId: string,
  params: {
    message: string;
    images?: string[];
    attachments?: RoomoteMessageAttachment[];
  },
): Promise<SendMessageResponse> {
  return apiFetch(
    config,
    `/api/mcp/tasks/${encodeURIComponent(taskId)}/steer_message`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to send message',
  );
}

export async function createEnvironment(
  config: RoomoteConfig,
  params: { config: unknown },
): Promise<CreateEnvironmentResponse> {
  return apiFetch(
    config,
    '/api/mcp/environments',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to create environment',
  );
}

export async function updateEnvironment(
  config: RoomoteConfig,
  params: {
    environmentId: string;
    config: unknown;
  },
): Promise<UpdateEnvironmentResponse> {
  return apiFetch(
    config,
    `/api/mcp/environments/${encodeURIComponent(params.environmentId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: params.config }),
    },
    'Failed to update environment',
  );
}

export async function finalizeEnvironmentRecipeResolution(
  config: RoomoteConfig,
  params: {
    environmentId: string;
    recipe: unknown;
  },
): Promise<{ success: boolean; environmentId: string }> {
  return apiFetch(
    config,
    `/api/mcp/environments/${encodeURIComponent(params.environmentId)}/recipe_resolution`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipe: params.recipe }),
    },
    'Failed to finalize the environment recipe',
  );
}

export async function recordEnvironmentVerification(
  config: RoomoteConfig,
  params: {
    environmentId: string;
    success: boolean;
    error?: string;
  },
): Promise<RecordVerificationResponse> {
  return apiFetch(
    config,
    `/api/mcp/environments/${encodeURIComponent(params.environmentId)}/verification`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        success: params.success,
        ...(params.error !== undefined ? { error: params.error } : {}),
      }),
    },
    'Failed to record environment verification',
  );
}

export async function saveTaskMemory(
  config: RoomoteConfig,
  runId: number,
  params: {
    outcome: string;
    decisions?: string[];
    rationale?: string;
    reusableFacts?: string[];
    unresolvedQuestions?: string[];
  },
): Promise<{ saved: boolean; reason?: string }> {
  return apiFetch(
    config,
    `/api/mcp/tasks/runs/${runId}/memory`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to save task memory',
  );
}

export async function updatePersonalization(
  config: RoomoteConfig,
  runId: number,
  params: { preference: string; confidence: 'explicit' | 'inferred' },
): Promise<{ saved: boolean; reason?: string }> {
  return apiFetch(
    config,
    `/api/mcp/tasks/runs/${runId}/personalization`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Failed to update personalization',
  );
}
