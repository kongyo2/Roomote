import type { DataVisualizationBlock } from './data-visualization';

export type SlackTableCell =
  | { type: 'raw_text'; text: string }
  | { type: 'rich_text'; elements: Array<Record<string, unknown>> };

export type SlackBlock =
  | DataVisualizationBlock
  | {
      type: 'section' | 'context' | 'actions';
      block_id?: string;
      expand?: boolean;
      text?: { type: string; text: string };
      accessory?: Record<string, unknown>;
      elements?: Record<string, unknown>[];
    }
  | {
      type: 'header';
      block_id?: string;
      text: { type: 'plain_text'; text: string; emoji?: boolean };
    }
  | {
      type: 'markdown';
      text: string;
    }
  | {
      type: 'rich_text';
      block_id?: string;
      elements: Array<Record<string, unknown>>;
    }
  | {
      type: 'divider';
    }
  | {
      type: 'image';
      block_id?: string;
      image_url: string;
      alt_text: string;
    }
  | {
      type: 'table';
      block_id?: string;
      rows: SlackTableCell[][];
      column_settings?: Array<{
        align?: 'left' | 'center' | 'right';
        is_wrapped?: boolean;
      }>;
    }
  | {
      type: 'container';
      block_id?: string;
      title: { type: 'plain_text'; text: string; emoji?: boolean };
      subtitle?: { type: string; text: string };
      icon?: Record<string, unknown>;
      has_header_divider?: boolean;
      width?: 'narrow' | 'standard' | 'wide' | 'full';
      child_blocks: SlackBlock[];
    };

export const DEFAULT_SLACK_ACK_EMOJI = 'eyes';
export const DEFAULT_SLACK_COMPLETION_EMOJI = 'white_check_mark';
export const DEFAULT_SLACK_CANCEL_EMOJI = 'x';

export function buildSlackThreadPermalink(params: {
  slackWorkspaceDomain?: string | null;
  slackTeamId?: string | null;
  slackChannelId?: string | null;
  threadTs?: string | null;
  messageTs?: string | null;
}): string | null {
  const slackChannelId = params.slackChannelId?.trim();
  const threadTs = params.threadTs?.trim();
  const messageTs = params.messageTs?.trim();

  if (!slackChannelId || !threadTs) {
    return null;
  }

  const slackWorkspaceDomain = params.slackWorkspaceDomain?.trim();
  const slackTeamId = params.slackTeamId?.trim();

  if (!slackWorkspaceDomain && slackTeamId && !messageTs) {
    return `https://slack.com/app_redirect?channel=${encodeURIComponent(slackChannelId)}&team=${encodeURIComponent(slackTeamId)}`;
  }

  const origin = slackWorkspaceDomain
    ? `https://${encodeURIComponent(slackWorkspaceDomain)}.slack.com`
    : 'https://app.slack.com';
  const permalinkTs = (messageTs || threadTs).replaceAll('.', '');

  return `${origin}/archives/${encodeURIComponent(slackChannelId)}/p${permalinkTs}?thread_ts=${encodeURIComponent(threadTs)}&cid=${encodeURIComponent(slackChannelId)}`;
}

const SLACK_CHANNEL_ID = /^[A-Z0-9]+$/i;
const SLACK_PERMALINK_TIMESTAMP = /^\d{7,}$/;
const SLACK_TIMESTAMP = /^\d+(?:\.\d+)?$/;

function parseSlackLink(raw: string): {
  segments: string[];
  teamDomain: string | null;
} | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (host !== 'slack.com' && !host.endsWith('.slack.com')) {
    return null;
  }

  try {
    const segments = url.pathname
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => decodeURIComponent(segment));
    const teamDomain = host.endsWith('.slack.com')
      ? host.slice(0, -'.slack.com'.length)
      : null;
    return {
      segments,
      teamDomain: teamDomain && teamDomain !== 'app' ? teamDomain : null,
    };
  } catch {
    return null;
  }
}

export function parseSlackMessagePermalink(raw: string): {
  teamId: string | null;
  teamDomain: string | null;
  channelId: string;
  messageId: string;
} | null {
  const parsedLink = parseSlackLink(raw);
  if (!parsedLink) return null;
  const { segments, teamDomain } = parsedLink;

  if (segments[0] === 'archives' && segments.length === 3) {
    const channelId = segments[1] ?? '';
    const permalinkTs = (segments[2] ?? '').replace(/^p/i, '');
    if (
      !SLACK_CHANNEL_ID.test(channelId) ||
      !SLACK_PERMALINK_TIMESTAMP.test(permalinkTs)
    ) {
      return null;
    }

    return {
      teamId: null,
      teamDomain,
      channelId,
      messageId: `${permalinkTs.slice(0, -6)}.${permalinkTs.slice(-6)}`,
    };
  }

  if (
    segments[0] === 'client' &&
    segments[3] === 'thread' &&
    segments.length === 5
  ) {
    const teamId = segments[1] ?? '';
    const channelId = segments[2] ?? '';
    const threadTarget = segments[4] ?? '';
    const messageId = threadTarget.startsWith(`${channelId}-`)
      ? threadTarget.slice(channelId.length + 1)
      : '';
    if (
      !SLACK_CHANNEL_ID.test(teamId) ||
      !SLACK_CHANNEL_ID.test(channelId) ||
      !SLACK_TIMESTAMP.test(messageId)
    ) {
      return null;
    }

    return { teamId, teamDomain: null, channelId, messageId };
  }

  return null;
}

export function parseSlackChannelPermalink(raw: string): {
  teamId: string | null;
  teamDomain: string | null;
  channelId: string;
} | null {
  const parsedLink = parseSlackLink(raw);
  if (!parsedLink) return null;
  const { segments, teamDomain } = parsedLink;

  if (segments[0] === 'archives' && segments.length === 2) {
    const channelId = segments[1] ?? '';
    return SLACK_CHANNEL_ID.test(channelId)
      ? { teamId: null, teamDomain, channelId }
      : null;
  }

  if (segments[0] === 'client' && segments.length === 3) {
    const teamId = segments[1] ?? '';
    const channelId = segments[2] ?? '';
    return SLACK_CHANNEL_ID.test(teamId) && SLACK_CHANNEL_ID.test(channelId)
      ? { teamId, teamDomain: null, channelId }
      : null;
  }

  return null;
}

export type SlackMessageToken =
  | { type: 'text'; text: string }
  | { type: 'user'; userId: string; label: string | null }
  | { type: 'channel'; channelId: string; label: string | null }
  | { type: 'usergroup'; usergroupId: string; label: string | null }
  | { type: 'broadcast'; name: string }
  | { type: 'link'; url: string; label: string | null };

export const SLACK_RESOLVE_USERS_MAX_IDS = 50;
export const SLACK_RESOLVE_CHANNELS_MAX_IDS = 10;

const SLACK_USER_REFERENCE_PATTERN = /^@([UW][A-Z0-9]+)(?:\|([^|]*))?$/;
const SLACK_CHANNEL_REFERENCE_PATTERN = /^#([CDG][A-Z0-9]+)(?:\|([^|]*))?$/;
const SLACK_USERGROUP_REFERENCE_PATTERN =
  /^!subteam\^([A-Z0-9]+)(?:\|([^|]*))?$/;
const SLACK_BROADCAST_REFERENCE_PATTERN = /^!(here|channel|everyone)(?:\|.*)?$/;
const SLACK_LINK_REFERENCE_PATTERN =
  /^((?:https?:\/\/|mailto:)[^|\s]+)(?:\|(.*))?$/;

function normalizeSlackTokenLabel(label: string | undefined): string | null {
  const trimmed = label?.trim().replace(/^@/, '') ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

function parseSlackReference(inner: string): SlackMessageToken | null {
  const user = SLACK_USER_REFERENCE_PATTERN.exec(inner);
  if (user?.[1]) {
    return {
      type: 'user',
      userId: user[1],
      label: normalizeSlackTokenLabel(user[2]),
    };
  }

  const channel = SLACK_CHANNEL_REFERENCE_PATTERN.exec(inner);
  if (channel?.[1]) {
    return {
      type: 'channel',
      channelId: channel[1],
      label: normalizeSlackTokenLabel(channel[2]),
    };
  }

  const usergroup = SLACK_USERGROUP_REFERENCE_PATTERN.exec(inner);
  if (usergroup?.[1]) {
    return {
      type: 'usergroup',
      usergroupId: usergroup[1],
      label: normalizeSlackTokenLabel(usergroup[2]),
    };
  }

  const broadcast = SLACK_BROADCAST_REFERENCE_PATTERN.exec(inner);
  if (broadcast?.[1]) {
    return { type: 'broadcast', name: broadcast[1] };
  }

  const link = SLACK_LINK_REFERENCE_PATTERN.exec(inner);
  if (link?.[1]) {
    const url = link[1];
    const label = link[2]?.trim() ?? '';
    const redundantLabels = new Set([url, url.replace(/^mailto:/, '')]);
    return {
      type: 'link',
      url,
      label: label.length > 0 && !redundantLabels.has(label) ? label : null,
    };
  }

  return null;
}

export function parseSlackMessageTokens(text: string): SlackMessageToken[] {
  const tokens: SlackMessageToken[] = [];
  let textStart = 0;
  let index = 0;

  while (index < text.length) {
    const open = text.indexOf('<', index);
    if (open === -1) {
      break;
    }

    let cursor = open + 1;
    while (
      cursor < text.length &&
      text[cursor] !== '>' &&
      text[cursor] !== '<'
    ) {
      cursor += 1;
    }

    if (cursor >= text.length) {
      break;
    }

    if (text[cursor] === '<') {
      index = cursor;
      continue;
    }

    const token = parseSlackReference(text.slice(open + 1, cursor));
    if (token) {
      if (open > textStart) {
        tokens.push({ type: 'text', text: text.slice(textStart, open) });
      }
      tokens.push(token);
      textStart = cursor + 1;
    }
    index = cursor + 1;
  }

  if (textStart < text.length) {
    tokens.push({ type: 'text', text: text.slice(textStart) });
  }

  return tokens;
}

export function extractSlackUserMentionIds(text: string): string[] {
  const userIds = new Set<string>();
  for (const token of parseSlackMessageTokens(text)) {
    if (token.type === 'user') {
      userIds.add(token.userId);
    }
  }
  return [...userIds];
}

export function extractSlackChannelMentionIds(text: string): string[] {
  const channelIds = new Set<string>();
  for (const token of parseSlackMessageTokens(text)) {
    if (token.type === 'channel') {
      channelIds.add(token.channelId);
    }
  }
  return [...channelIds];
}

export function buildSlackChannelUrl(params: {
  slackChannelId: string;
  slackTeamId?: string | null;
  slackWorkspaceDomain?: string | null;
}): string | null {
  const slackChannelId = params.slackChannelId.trim();
  if (!slackChannelId) {
    return null;
  }

  const slackWorkspaceDomain = params.slackWorkspaceDomain?.trim();
  if (slackWorkspaceDomain) {
    return `https://${encodeURIComponent(slackWorkspaceDomain)}.slack.com/archives/${encodeURIComponent(slackChannelId)}`;
  }

  const slackTeamId = params.slackTeamId?.trim();
  if (slackTeamId) {
    return `https://slack.com/app_redirect?channel=${encodeURIComponent(slackChannelId)}&team=${encodeURIComponent(slackTeamId)}`;
  }

  return null;
}

export function buildSlackUserProfileUrl(params: {
  slackUserId: string;
  slackTeamId?: string | null;
  slackWorkspaceDomain?: string | null;
}): string | null {
  const slackUserId = params.slackUserId.trim();
  if (!slackUserId) {
    return null;
  }

  const slackWorkspaceDomain = params.slackWorkspaceDomain?.trim();
  if (slackWorkspaceDomain) {
    return `https://${encodeURIComponent(slackWorkspaceDomain)}.slack.com/team/${encodeURIComponent(slackUserId)}`;
  }

  const slackTeamId = params.slackTeamId?.trim();
  if (slackTeamId) {
    return `slack://user?team=${encodeURIComponent(slackTeamId)}&id=${encodeURIComponent(slackUserId)}`;
  }

  return null;
}
