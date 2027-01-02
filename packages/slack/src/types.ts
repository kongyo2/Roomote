export interface SlackFile {
  id: string;
  name: string;
  mimetype: string;
  filetype: string;
  url_private: string;
  url_private_download: string;
  size: number;
}

export interface SlackMessage {
  channel?: string;
  thread_ts?: string;
  text?: string;
  blocks?: unknown[];
  attachments?: unknown[];
  unfurl_links?: boolean;
  unfurl_media?: boolean;
  metadata?: SlackMessageMetadata;
  client_msg_id?: string;
}

export interface SlackResponse {
  ok: boolean;
  channel?: string;
  ts?: string;
  message_ts?: string;
  error?: string;
  message?: Record<string, unknown>;
}

export interface SlackPostMessageResult {
  ts?: string;
  slackErrorCode?: string;
  transportError?: boolean;
  skippedMissingThreadRoot?: boolean;
}

export interface SlackMessageMetadata {
  event_type: string;
  event_payload: Record<string, unknown>;
}

export interface SlackThreadMessage {
  user: string;
  username?: string;
  text: string;
  authoredText?: string;
  ts: string;
  bot_id?: string;
  type: string;
  blocks?: unknown[];
  attachments?: unknown[];
  files?: SlackFile[];
}

export interface SlackChannelMessage extends SlackThreadMessage {
  thread_ts?: string;
}

export interface SlackConversationMessage {
  text: string;
  authoredText?: string;
  agentContext?: string;
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  blocks?: unknown[];
  attachments?: unknown[];
  files?: SlackFile[];
}

export interface SlackUserInfo {
  ok: boolean;
  user?: {
    id: string;
    name: string;
    real_name: string;
    profile: {
      display_name: string;
      real_name: string;
      title?: string;
      email?: string;
    };
  };
  error?: string;
}

export interface SlackEvent {
  type: string;
  subtype?: string;
  channel: string;
  user: string;
  text: string;
  authoredText?: string;
  agentContext?: string;
  ts: string;
  deliveryTs?: string;
  thread_ts?: string;
  bot_id?: string;
  app_id?: string;
  blocks?: unknown[];
  files?: SlackFile[];
  attachments?: unknown[];
  processedImages?: string[];
  processedAttachmentTexts?: string[];
  processedVideoDescriptions?: string[];
  channel_type?: string;
  statuspageWarningText?: string;
}

export type SlackFunctionExecutionInput =
  | string
  | number
  | boolean
  | null
  | Record<string, unknown>
  | unknown[];

export interface SlackFunctionExecutedEvent {
  type: 'function_executed';
  function_execution_id: string;
  bot_access_token: string;
  event_ts?: string;
  function: {
    callback_id: string;
  };
  inputs: Record<string, SlackFunctionExecutionInput>;
}

export type SlackInteractiveAction =
  | {
      type: 'static_select';
      action_id?: string;
      selected_option: {
        text: { text: string };
        value: string;
      } | null;
    }
  | {
      type: 'radio_buttons';
      action_id?: string;
      selected_option: {
        text: { text: string };
        value: string;
      } | null;
    }
  | {
      type: 'button';
      action_id?: string;
      text: { text: string };
      value: string | null;
    };

export interface SlackInteractivePayload {
  type: string;
  team: {
    id: string;
    domain: string;
  };
  user: {
    id: string;
    name: string;
  };
  channel: {
    id: string;
    name: string;
  };
  message: {
    ts: string;
    thread_ts?: string;
    blocks?: unknown[];
  };
  container?: {
    message_ts?: string;
    thread_ts?: string;
  };
  actions: SlackInteractiveAction[];
  state: {
    values: Record<string, Record<string, SlackInteractiveAction>>;
  };
  response_url: string;
  trigger_id: string;
}

export interface SlackLinkSharedEvent extends SlackEvent {
  type: 'link_shared';
  message_ts: string;
  links: {
    domain: string;
    url: string;
  }[];
}

export interface SlackEntityDetailsRequestedEvent extends SlackEvent {
  type: 'entity_details_requested';
  trigger_id: string;
  external_ref: {
    id: string;
    type: string;
  };
}

export interface SlackMemberJoinedChannelEvent {
  type: 'member_joined_channel';
  channel: string;
  user: string;
  channel_type?: string;
  inviter?: string;
  event_ts: string;
  team?: string;
}

export interface SlackReactionAddedEvent {
  type: 'reaction_added';
  user: string;
  reaction: string;
  item: {
    type: 'message';
    channel: string;
    ts: string;
  };
  item_user?: string;
  event_ts: string;
}

export interface TaskUnfurlData {
  taskId: string;
  title: string;
  status: string;
  createdBy: string;
  createdBySlackUserId?: string;
  assignee: string | null;
  createdAt: number;
  updatedAt: number;
  url: string;
}

interface SlackWorkObjectUser {
  user_id?: string;
  text?: string;
  email?: string;
}

export interface SlackWorkObjectUserField {
  user: SlackWorkObjectUser;
  type: 'slack#/types/user';
}

export interface SlackWorkObjectDescriptionField {
  value: string;
  format?: 'markdown' | 'plain_text';
}

export interface SlackWorkObjectTimestampField {
  value: number;
}

export interface SlackWorkObjectStatusField {
  value: string;
  tag_color?: string;
  link?: string;
}

type SlackWorkObjectDateFieldType =
  | 'slack#/types/date'
  | 'slack#/types/timestamp';

export interface SlackWorkObjectDateField {
  value: string | number;
  type: SlackWorkObjectDateFieldType;
}

interface SlackWorkObjectPriorityIcon {
  alt_text: string;
  url: string;
}

export interface SlackWorkObjectPriorityField {
  value: string;
  icon?: SlackWorkObjectPriorityIcon;
  link?: string;
}

export interface WorkObjectEntity {
  fields: {
    description?: SlackWorkObjectDescriptionField;
    created_by?: SlackWorkObjectUserField;
    date_created?: SlackWorkObjectTimestampField;
    date_updated?: SlackWorkObjectTimestampField;
    assignee?: SlackWorkObjectUserField;
    status?: SlackWorkObjectStatusField;
    due_date?: SlackWorkObjectDateField;
    priority?: SlackWorkObjectPriorityField;
    product_icon?: string;
    [key: string]: unknown;
  };
}

export interface WorkObjectEntityAttributes {
  title: {
    text: string;
  };
  display_id?: string;
  display_type?: string;
  product_name?: string;
  product_icon?: {
    alt_text: string;
    url: string;
  };
}

export interface WorkObjectMetadataEntity {
  app_unfurl_url?: string;
  url: string;
  triggerId?: string;
  external_ref: {
    id: string;
    type?: string;
  };
  entity_type: 'slack#/entities/task';
  entity_payload: {
    attributes: WorkObjectEntityAttributes;
    fields: WorkObjectEntity['fields'];
    custom_fields?: unknown[];
    display_order?: string[];
  };
}

export interface WorkObjectMetadata {
  entities: WorkObjectMetadataEntity[];
}

export interface WorkObjectUnfurl {
  blocks: {
    type: 'section';
    text: {
      type: 'mrkdwn';
      text: string;
    };
  }[];
}
