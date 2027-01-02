import { asBoolean } from './primitives';

export const ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL = 'roomote_runtime' as const;

export const TASK_MESSAGE_PROTOCOLS = [
  ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
] as const;

export type TaskMessageEventType = `roomote_runtime.${string}`;

export type TaskMessageRole = 'user' | 'assistant' | 'system' | 'tool' | null;

export type TaskMessageProtocol = (typeof TASK_MESSAGE_PROTOCOLS)[number];

export interface McpContentAnnotations {
  audience?: Array<'user' | 'assistant'>;
  priority?: number;
}

export interface McpTextContentBlock {
  type: 'text';
  text: string;
  annotations?: McpContentAnnotations;
}

export interface McpImageContentBlock {
  type: 'image';
  data: string;
  mimeType: string;
  annotations?: McpContentAnnotations;
}

export interface McpAudioContentBlock {
  type: 'audio';
  data: string;
  mimeType: string;
  annotations?: McpContentAnnotations;
}

export interface McpEmbeddedResource {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  size?: number;
}

export interface McpResourceContentBlock {
  type: 'resource';
  resource: McpEmbeddedResource;
  annotations?: McpContentAnnotations;
}

export interface McpResourceLinkContentBlock {
  type: 'resource_link';
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  size?: number;
  annotations?: McpContentAnnotations;
}

export type McpContentBlock =
  | McpTextContentBlock
  | McpImageContentBlock
  | McpAudioContentBlock
  | McpResourceContentBlock
  | McpResourceLinkContentBlock;

export type TaskMessageContentBlock =
  | McpContentBlock
  | {
      type: string;
      [key: string]: unknown;
    };

export type TaskMessageMetadata = Record<string, unknown>;

export type TaskMessagePayload = Record<string, unknown>;

export interface TaskMessageEnvelopeCore {
  eventType: TaskMessageEventType;
  contentBlocks?: TaskMessageContentBlock[] | null;
  metadata?: TaskMessageMetadata | null;
  payload?: TaskMessagePayload | null;
}

export interface RoomoteTranscriptMessage {
  id: string;
  taskId: string;
  ts: number;
  eventType: string;
  role: TaskMessageRole;
  text: string | null;
  images: string[];
  metadata: TaskMessageMetadata | null;
  visibleInTranscript: boolean;
}

export interface RoomoteTranscriptMessagesResponse {
  messages: RoomoteTranscriptMessage[];
  returned: number;
}

export const TRANSCRIPT_VISIBILITY_METADATA_KEY = 'visibleInTranscript';

export const PR_REVIEW_NOTIFICATION_TASK_MESSAGE_SOURCE =
  'pr_review_notification';

export const PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE =
  'pr_status_notification';

export const PR_CONFLICT_NOTIFICATION_TASK_MESSAGE_SOURCE =
  'pr_conflict_notification';

export const TASK_KICKOFF_MESSAGE_SOURCE = 'task_kickoff';

export const OUT_OF_BAND_TASK_MESSAGE_SOURCES = [
  PR_REVIEW_NOTIFICATION_TASK_MESSAGE_SOURCE,
  PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE,
  PR_CONFLICT_NOTIFICATION_TASK_MESSAGE_SOURCE,
  TASK_KICKOFF_MESSAGE_SOURCE,
] as const;

export const RESURFACE_OUT_OF_BAND_TASK_MESSAGE_SOURCES = [
  PR_REVIEW_NOTIFICATION_TASK_MESSAGE_SOURCE,
  PR_STATUS_NOTIFICATION_TASK_MESSAGE_SOURCE,
  PR_CONFLICT_NOTIFICATION_TASK_MESSAGE_SOURCE,
] as const;

export const OUT_OF_BAND_RESURFACED_AT_METADATA_KEY = 'outOfBandResurfacedAt';

export function isVisibleInTranscript(
  metadata: TaskMessageMetadata | null | undefined,
): boolean {
  const visibleInTranscript = asBoolean(
    metadata?.[TRANSCRIPT_VISIBILITY_METADATA_KEY],
  );

  return visibleInTranscript ?? true;
}

export function withTranscriptVisibility(
  metadata: TaskMessageMetadata | null | undefined,
  visibleInTranscript: boolean | undefined,
): TaskMessageMetadata | null {
  if (visibleInTranscript === undefined) {
    return metadata ?? null;
  }

  return {
    ...(metadata ?? {}),
    [TRANSCRIPT_VISIBILITY_METADATA_KEY]: visibleInTranscript,
  };
}

export function getTextFromContentBlocks(
  blocks: TaskMessageContentBlock[] | null | undefined,
): string | null {
  if (!blocks || blocks.length === 0) {
    return null;
  }

  const textParts = blocks
    .map((block) => {
      if (block.type !== 'text') {
        return null;
      }

      return typeof block.text === 'string' ? block.text : null;
    })
    .filter((part): part is string => !!part);

  if (textParts.length === 0) {
    return null;
  }

  return textParts.join('\n');
}

export function getImageUrisFromContentBlocks(
  blocks: TaskMessageContentBlock[] | null | undefined,
): string[] {
  if (!blocks || blocks.length === 0) {
    return [];
  }

  const images: string[] = [];

  for (const block of blocks) {
    if (block.type === 'image') {
      if (
        typeof block.data === 'string' &&
        typeof block.mimeType === 'string'
      ) {
        images.push(`data:${block.mimeType};base64,${block.data}`);
      }

      continue;
    }

    if (block.type === 'resource_link' && typeof block.uri === 'string') {
      images.push(block.uri);
    }
  }

  return images;
}
