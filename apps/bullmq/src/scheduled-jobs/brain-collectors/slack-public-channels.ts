import {
  BRAIN_COLLECTOR_IDS,
  BRAIN_PAGE_TYPES,
  brainNamespacePrefix,
  renderBrainFrontmatter,
} from '@roomote/types';
import {
  db,
  eq,
  getBrainSyncState,
  slackInstallations,
} from '@roomote/db/server';
import { createSlackWebClient } from '@roomote/slack';
import { isBrainSourceAvailable } from '@roomote/sdk/server';

import type {
  BrainCollector,
  CollectorItemUpdate,
  CollectorPage,
  CollectorPageRetirement,
  CollectorResult,
  CollectorStateUpdate,
} from './contracts';
import {
  brainSafeIdentityValue,
  personIdentitySlug,
  type PersonIdentityReference,
} from './identity';
import {
  isSlackDayPageCensusComplete,
  reconcileSlackDayPages,
} from './slack-day-page-inventory';

const LOG_PREFIX = '[brainCollectors]';

export type SlackChannelMessage = {
  teamId: string;
  channelId: string;
  channelName: string;
  ts: string;
  userId: string | null;
  userLabel?: string;
  person?: PersonIdentityReference;
  text: string;
};

const SLACK_HISTORY_LIMIT_PER_CHANNEL = 200;
const SLACK_INCREMENTAL_WINDOW_MS = 24 * 60 * 60 * 1000;

const SLACK_INCREMENTAL_MAX_PAGES = 50;

const SLACK_MIN_WINDOW_MS = 1000;
const SLACK_FIRST_PASS_WINDOW_MS = 24 * 60 * 60 * 1000;
const SLACK_CHANNEL_LIST_PAGE_LIMIT = 999;
const SLACK_CHANNEL_LIST_MAX_PAGES = 10;

const SLACK_SKIPPED_SUBTYPES = new Set([
  'channel_join',
  'channel_leave',
  'channel_topic',
  'channel_purpose',
  'channel_name',
  'channel_archive',
  'channel_unarchive',
  'bot_add',
  'bot_remove',
]);

function slackTsToDate(ts: string): Date | null {
  const seconds = Number.parseFloat(ts);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  return new Date(Math.floor(seconds * 1000));
}

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatUtcTime(date: Date): string {
  return date.toISOString().slice(11, 16);
}

export function groupSlackMessagesIntoDayPages(
  messages: SlackChannelMessage[],
): CollectorPage[] {
  const groups = new Map<
    string,
    {
      channelId: string;
      channelName: string;
      teamId: string;
      day: string;
      messages: Array<SlackChannelMessage & { at: Date }>;
    }
  >();

  for (const message of messages) {
    const at = slackTsToDate(message.ts);

    if (!at || !message.text.trim()) {
      continue;
    }

    const day = formatUtcDay(at);
    const key = `${message.teamId}/${message.channelId}/${day}`;
    const group = groups.get(key) ?? {
      teamId: message.teamId,
      channelId: message.channelId,
      channelName: message.channelName,
      day,
      messages: [],
    };

    group.messages.push({ ...message, at });
    groups.set(key, group);
  }

  return [...groups.values()]
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.teamId.localeCompare(b.teamId) ||
        a.channelName.localeCompare(b.channelName),
    )
    .flatMap((group) => {
      const sortedMessages = group.messages.sort(
        (a, b) => Number.parseFloat(a.ts) - Number.parseFloat(b.ts),
      );
      const pages: CollectorPage[] = [];

      for (
        let start = 0;
        start < sortedMessages.length;
        start += SLACK_HISTORY_LIMIT_PER_CHANNEL
      ) {
        const chunk = sortedMessages.slice(
          start,
          start + SLACK_HISTORY_LIMIT_PER_CHANNEL,
        );
        const lines = chunk.map((message) => {
          const author =
            message.person && message.userId
              ? `[${message.person.title}](${message.person.slug}) (${message.userId})`
              : `<${
                  message.userLabel && message.userId
                    ? `${message.userLabel} (${message.userId})`
                    : (message.userId ?? 'unknown')
                }>`;
          return `- [${formatUtcTime(message.at)}] ${author}: ${message.text.trim()}`;
        });
        const firstTs = chunk[0]!.ts.replace('.', '-');
        const lastTs = chunk.at(-1)!.ts.replace('.', '-');
        const slug =
          `${brainNamespacePrefix('slack')}${group.teamId}/${group.channelId}/${group.day}/${firstTs}-${lastTs}`.toLowerCase();
        const people = new Set<string>();
        for (const message of chunk) {
          if (!message.person) continue;
          people.add(message.person.slug);
        }

        pages.push({
          slug,
          title: `#${group.channelName} — ${group.day}`,
          content: [
            ...renderBrainFrontmatter({
              type: BRAIN_PAGE_TYPES.slackDay,
              title: `#${group.channelName} — ${group.day}`,
              created: group.day,
              fields: [`date: ${group.day}`],
            }),
            '',
            `# #${group.channelName} — ${group.day}`,
            '',
            `Slack public channel #${group.channelName} (${group.channelId}), messages on ${group.day} (times UTC).`,
            '',
            ...lines,
          ].join('\n'),
          timelineEvidence: [...people].map((personSlug) => ({
            slug: personSlug,
            date: group.day,
            summary: 'Participated in a public Slack channel',
            source: `slack:channel-day:${group.teamId}/${group.channelId}/${group.day}`,
          })),
        });
      }

      return pages;
    });
}

function getSlackErrorCode(error: unknown): string | null {
  const data = (error as { data?: { error?: unknown } } | null)?.data;

  return typeof data?.error === 'string' ? data.error : null;
}

type RawSlackMessage = {
  ts?: string;
  text?: string;
  user?: string;
  bot_id?: string;
  type?: string;
  subtype?: string;
};

function toSlackChannelMessages(
  messages: RawSlackMessage[],
  channel: { id: string; name: string; teamId: string },
  userLabels: ReadonlyMap<string, PersonIdentityReference> = new Map(),
): SlackChannelMessage[] {
  const collected: SlackChannelMessage[] = [];

  for (const message of messages) {
    if (
      !message.ts ||
      (message.type && message.type !== 'message') ||
      (message.subtype && SLACK_SKIPPED_SUBTYPES.has(message.subtype)) ||
      !message.text?.trim() ||
      !slackTsToDate(message.ts)
    ) {
      continue;
    }

    collected.push({
      teamId: channel.teamId,
      channelId: channel.id,
      channelName: channel.name,
      ts: message.ts,
      userId: message.user ?? message.bot_id ?? null,
      userLabel: message.user
        ? userLabels.get(`${channel.teamId}/${message.user}`)?.title
        : undefined,
      person: message.user
        ? userLabels.get(`${channel.teamId}/${message.user}`)
        : undefined,
      text: message.text,
    });
  }

  return collected;
}

async function loadSlackAuthorLabels(): Promise<
  Map<string, PersonIdentityReference>
> {
  try {
    const mappings = await db.query.slackUserMappings.findMany({
      with: {
        user: {
          columns: {
            id: true,
            name: true,
            createdAt: true,
            deletedAt: true,
          },
        },
      },
    });

    return new Map(
      mappings.flatMap(({ slackTeamId, slackUserId, user }) => {
        const title = brainSafeIdentityValue(user.name);
        return !user.deletedAt && title
          ? [
              [
                `${slackTeamId}/${slackUserId}`,
                {
                  slug: personIdentitySlug(user.id),
                  title,
                  effectiveDate: user.createdAt,
                },
              ] as const,
            ]
          : [];
      }),
    );
  } catch (error) {
    console.warn(
      `${LOG_PREFIX} could not resolve Slack author names: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return new Map();
  }
}

async function listPublicMemberChannels(
  client: ReturnType<typeof createSlackWebClient>,
): Promise<Array<{ id: string; name: string }>> {
  const channels: Array<{ id: string; name: string }> = [];
  let cursor: string | undefined;

  for (let page = 0; page < SLACK_CHANNEL_LIST_MAX_PAGES; page++) {
    const response = await client.conversations.list({
      types: 'public_channel',
      exclude_archived: true,
      limit: SLACK_CHANNEL_LIST_PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    });

    for (const channel of response.channels ?? []) {
      if (
        channel.id &&
        channel.name &&
        channel.is_member === true &&
        channel.is_private !== true
      ) {
        channels.push({ id: channel.id, name: channel.name });
      }
    }

    cursor = response.response_metadata?.next_cursor || undefined;

    if (!cursor) {
      break;
    }
  }

  return channels;
}

async function collectSlackPublicChannelMessages(input: {
  now: Date;
  limit: number;
}): Promise<CollectorResult> {
  if (!(await isSlackDayPageCensusComplete())) {
    return { pages: [], nextSince: null };
  }

  const userLabels = await loadSlackAuthorLabels();
  const installations = await db
    .select()
    .from(slackInstallations)
    .where(eq(slackInstallations.isActive, true));

  const entries: Array<{
    key: string;
    stateId: string;
    teamId: string;
    channel: { id: string; name: string };
    client: ReturnType<typeof createSlackWebClient>;
  }> = [];
  let scopeWarned = false;

  for (const installation of installations) {
    const client = createSlackWebClient(installation.botAccessToken);

    let channels: Array<{ id: string; name: string }>;
    try {
      channels = await listPublicMemberChannels(client);
    } catch (error) {
      const code = getSlackErrorCode(error);

      if (code === 'missing_scope' || code === 'invalid_auth') {
        console.warn(
          `${LOG_PREFIX} slack team ${installation.teamId}: conversations.list failed with ${code}; producing no pages (the app manifest may lack the channels:read scope)`,
        );
        continue;
      }

      throw error;
    }

    for (const channel of channels) {
      const key = `${installation.teamId}/${channel.id}`;
      entries.push({
        key,
        stateId: `${slackPublicChannelsCollector.id}:${key}`,
        teamId: installation.teamId,
        channel,
        client,
      });
    }
  }

  const entriesWithState = await Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      state: await getBrainSyncState(db, entry.stateId),
    })),
  );

  const stateUpdates: CollectorStateUpdate[] = [];
  const backfillState = await getBrainSyncState(
    db,
    slackPublicChannelsCollector.id,
  );

  if (backfillState?.backfillCompletedAt) {
    const cursor = parseSlackBackfillCursor(
      backfillState.backfillCursor ?? null,
    );
    const backfilled = new Set(cursor?.completed ?? []);

    if (entries.some((entry) => !backfilled.has(entry.key))) {
      stateUpdates.push({
        collectorId: slackPublicChannelsCollector.id,
        backfillCompletedAt: null,
      });
    }
  }

  entriesWithState.sort(
    (a, b) =>
      (a.state?.watermark?.getTime() ?? 0) -
        (b.state?.watermark?.getTime() ?? 0) || a.key.localeCompare(b.key),
  );

  const pages: CollectorPage[] = [];
  const itemUpdates: CollectorItemUpdate[] = [];
  const pageRetirements: CollectorPageRetirement[] = [];
  const nowMs = input.now.getTime();

  for (const entry of entriesWithState) {
    const savedWatermarkMs = entry.state?.watermark?.getTime();
    const oldestMs = Math.min(
      savedWatermarkMs ?? nowMs - SLACK_FIRST_PASS_WINDOW_MS,
      nowMs,
    );
    let effectiveWindowMs = Math.min(
      SLACK_INCREMENTAL_WINDOW_MS,
      Math.max(0, nowMs - oldestMs),
    );

    if (effectiveWindowMs <= 0) {
      if (savedWatermarkMs && savedWatermarkMs > nowMs) {
        stateUpdates.push({
          collectorId: entry.stateId,
          watermark: input.now,
        });
      }
      continue;
    }

    let messages: RawSlackMessage[] = [];
    let complete = false;

    try {
      for (;;) {
        const oldest = (oldestMs / 1000).toFixed(3);
        const latest = ((oldestMs + effectiveWindowMs) / 1000).toFixed(3);
        const attempt: RawSlackMessage[] = [];
        let cursor: string | undefined;
        let requestPages = 0;

        do {
          const history = await entry.client.conversations.history({
            channel: entry.channel.id,
            limit: SLACK_HISTORY_LIMIT_PER_CHANNEL,
            oldest,
            latest,
            ...(cursor ? { cursor } : {}),
          });

          attempt.push(...(history.messages ?? []));
          cursor = history.response_metadata?.next_cursor || undefined;
          requestPages++;
        } while (cursor && requestPages < SLACK_INCREMENTAL_MAX_PAGES);

        if (!cursor) {
          messages = attempt;
          complete = true;
          break;
        }

        if (effectiveWindowMs <= SLACK_MIN_WINDOW_MS) {
          console.warn(
            `${LOG_PREFIX} slack channel ${entry.channel.id} exceeded ${SLACK_INCREMENTAL_MAX_PAGES} pages within ${SLACK_MIN_WINDOW_MS / 1000} second; holding this channel's watermark`,
          );
          messages = [];
          break;
        }

        effectiveWindowMs = Math.max(
          SLACK_MIN_WINDOW_MS,
          Math.floor(effectiveWindowMs / 2),
        );
      }
    } catch (error) {
      const code = getSlackErrorCode(error);

      if (code === 'missing_scope' || code === 'invalid_auth') {
        if (!scopeWarned) {
          console.warn(
            `${LOG_PREFIX} slack team ${entry.key.split('/')[0]}: conversations.history failed with ${code}; holding affected channel watermarks (the app manifest likely lacks the channels:history scope)`,
          );
          scopeWarned = true;
        }
      } else {
        console.warn(
          `${LOG_PREFIX} slack channel ${entry.channel.id} history read failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      continue;
    }

    const channelPages = groupSlackMessagesIntoDayPages(
      toSlackChannelMessages(
        messages,
        {
          ...entry.channel,
          teamId: entry.teamId,
        },
        userLabels,
      ),
    );

    if (pages.length + channelPages.length > input.limit) {
      continue;
    }

    pages.push(...channelPages);

    const reconciliation = await reconcileSlackDayPages({
      pages: channelPages,
      now: input.now,
    });
    itemUpdates.push(...reconciliation.itemUpdates);
    pageRetirements.push(...reconciliation.pageRetirements);

    if (complete) {
      stateUpdates.push({
        collectorId: entry.stateId,
        watermark: new Date(oldestMs + effectiveWindowMs),
      });
    }
  }

  return { pages, nextSince: null, stateUpdates, itemUpdates, pageRetirements };
}

const SLACK_BACKFILL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

type SlackBackfillCursorState = {
  completed: string[];
  key: string | null;
  slackCursor: string | null;
  latest: string | null;
};

function parseSlackBackfillCursor(
  raw: string | null,
): SlackBackfillCursorState | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;

    if (parsed) {
      return {
        completed: Array.isArray(parsed.completed)
          ? parsed.completed.filter(
              (entry): entry is string => typeof entry === 'string',
            )
          : [],
        key: typeof parsed.key === 'string' ? parsed.key : null,
        slackCursor:
          typeof parsed.slackCursor === 'string' ? parsed.slackCursor : null,
        latest: typeof parsed.latest === 'string' ? parsed.latest : null,
      };
    }
  } catch {
    // Unreadable cursor: restart the backfill; slugs are idempotent upserts.
  }

  return null;
}

async function backfillSlackHistoryStep(rawCursor: string | null): Promise<{
  pages: CollectorPage[];
  nextCursor: string | null;
  done: boolean;
  itemUpdates?: CollectorItemUpdate[];
  pageRetirements?: CollectorPageRetirement[];
}> {
  const noProgress = { pages: [], nextCursor: rawCursor, done: false };

  if (!(await isSlackDayPageCensusComplete())) {
    return noProgress;
  }

  const userLabels = await loadSlackAuthorLabels();
  const installations = await db
    .select()
    .from(slackInstallations)
    .where(eq(slackInstallations.isActive, true));

  const entries: Array<{
    key: string;
    channelId: string;
    channelName: string;
    teamId: string;
    client: ReturnType<typeof createSlackWebClient>;
  }> = [];

  for (const installation of installations) {
    const client = createSlackWebClient(installation.botAccessToken);

    try {
      for (const channel of await listPublicMemberChannels(client)) {
        entries.push({
          key: `${installation.teamId}/${channel.id}`,
          teamId: installation.teamId,
          channelId: channel.id,
          channelName: channel.name,
          client,
        });
      }
    } catch (error) {
      const code = getSlackErrorCode(error);

      if (code === 'missing_scope' || code === 'invalid_auth') {
        console.warn(
          `${LOG_PREFIX} slack team ${installation.teamId}: backfill channel listing failed with ${code}; will retry next tick`,
        );
        continue;
      }

      throw error;
    }
  }

  if (entries.length === 0) {
    return noProgress;
  }

  entries.sort((a, b) => a.key.localeCompare(b.key));

  const state = parseSlackBackfillCursor(rawCursor);
  const completed = new Set(state?.completed ?? []);

  let entry = state?.key
    ? entries.find((candidate) => candidate.key === state.key)
    : undefined;

  if (!entry) {
    entry = entries.find((candidate) => !completed.has(candidate.key));
  }

  if (!entry) {
    return {
      pages: [],
      nextCursor: JSON.stringify({
        completed: [...completed].sort(),
        key: null,
        slackCursor: null,
        latest: null,
      }),
      done: true,
    };
  }
  const resuming = entry.key === state?.key;
  const slackCursor = resuming ? (state?.slackCursor ?? null) : null;
  const latest = resuming
    ? (state?.latest ??
      ((Date.now() - SLACK_FIRST_PASS_WINDOW_MS) / 1000).toFixed(3))
    : ((Date.now() - SLACK_FIRST_PASS_WINDOW_MS) / 1000).toFixed(3);
  const oldest = ((Date.now() - SLACK_BACKFILL_WINDOW_MS) / 1000).toFixed(3);

  let messages: RawSlackMessage[];
  let nextSlackCursor: string | null;
  try {
    const history = await entry.client.conversations.history({
      channel: entry.channelId,
      limit: SLACK_HISTORY_LIMIT_PER_CHANNEL,
      oldest,
      ...(latest ? { latest } : {}),
      ...(slackCursor ? { cursor: slackCursor } : {}),
    });

    messages = history.messages ?? [];
    nextSlackCursor = history.response_metadata?.next_cursor || null;
  } catch (error) {
    const code = getSlackErrorCode(error);

    if (code === 'missing_scope' || code === 'invalid_auth') {
      console.warn(
        `${LOG_PREFIX} slack backfill of channel ${entry.channelId} failed with ${code}; will retry next tick (the app manifest likely lacks the channels:history scope)`,
      );
      return noProgress;
    }

    throw error;
  }

  const pages = groupSlackMessagesIntoDayPages(
    toSlackChannelMessages(
      messages,
      {
        id: entry.channelId,
        name: entry.channelName,
        teamId: entry.teamId,
      },
      userLabels,
    ),
  );
  const { itemUpdates, pageRetirements } = await reconcileSlackDayPages({
    pages,
    now: new Date(),
  });

  if (nextSlackCursor) {
    return {
      pages,
      nextCursor: JSON.stringify({
        completed: [...completed].sort(),
        key: entry.key,
        slackCursor: nextSlackCursor,
        latest,
      }),
      done: false,
      itemUpdates,
      pageRetirements,
    };
  }

  completed.add(entry.key);

  return {
    pages,
    nextCursor: JSON.stringify({
      completed: [...completed].sort(),
      key: null,
      slackCursor: null,
      latest: null,
    }),
    done: false,
    itemUpdates,
    pageRetirements,
  };
}

export const slackPublicChannelsCollector: BrainCollector = {
  id: BRAIN_COLLECTOR_IDS.slackPublicChannels,
  displayName: 'Slack public channels',
  async isEnabled() {
    return isBrainSourceAvailable('slack');
  },
  async collect({ now, limit }) {
    return collectSlackPublicChannelMessages({ now, limit });
  },
  async backfill({ cursor }) {
    return backfillSlackHistoryStep(cursor);
  },
};
