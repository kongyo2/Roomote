import { PRODUCT_NAME } from '@roomote/types';
import { Env } from '@roomote/env';

import type {
  TaskUnfurlData,
  WorkObjectEntity,
  WorkObjectUnfurl,
  WorkObjectMetadataEntity,
  WorkObjectMetadata,
} from './types';

const TASK_URL_PATH_PREFIX = '/task/' as const;

function getProductIconUrl(): string {
  return `${Env.R_APP_URL}/android-chrome-192x192.png`;
}

export function extractTaskIdFromUrl(url: string): string | null {
  if (!url) {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (!parsed.pathname.startsWith(TASK_URL_PATH_PREFIX)) {
    return null;
  }

  const taskId = parsed.pathname
    .slice(TASK_URL_PATH_PREFIX.length)
    .replace(/\/+$/, '');

  if (!taskId) {
    return null;
  }

  return taskId;
}

export function buildWorkObjectEntity(data: TaskUnfurlData): WorkObjectEntity {
  const assigneeName = data.assignee ?? 'N/A';

  return {
    fields: {
      product_icon: getProductIconUrl(),
      created_by: {
        user: data.createdBySlackUserId
          ? { user_id: data.createdBySlackUserId }
          : { text: data.createdBy },
        type: 'slack#/types/user',
      },
      date_created: { value: data.createdAt },
      assignee: { user: { text: assigneeName }, type: 'slack#/types/user' },
    },
  } as const;
}

export function buildWorkObjectUnfurl(
  url: string,
  data: TaskUnfurlData,
  _entity: WorkObjectEntity,
): WorkObjectUnfurl {
  return {
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `<${url}|${data.title}>` },
      },
    ],
  } as const;
}

export function buildWorkObjectMetadataEntity(
  appUnfurlUrl: string,
  data: TaskUnfurlData,
  entity: WorkObjectEntity,
): WorkObjectMetadataEntity {
  return {
    app_unfurl_url: appUnfurlUrl,
    url: data.url,
    external_ref: {
      id: data.taskId,
      type: 'task',
    },
    entity_type: 'slack#/entities/task',
    entity_payload: {
      attributes: {
        title: {
          text: data.title,
        },
        display_id: '',
        display_type: 'Task',
        product_name: PRODUCT_NAME,
        product_icon: {
          alt_text: `${PRODUCT_NAME} task`,
          url: getProductIconUrl(),
        },
      },
      fields: entity.fields,
      display_order: ['created_by', 'assignee', 'date_created'],
    },
  };
}

export function buildWorkObjectMetadata(
  entities: WorkObjectMetadataEntity[],
): WorkObjectMetadata {
  return { entities };
}
