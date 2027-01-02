import { getRedis } from '@roomote/redis';
import { Env } from '@roomote/env';
import {
  and,
  asc,
  db,
  eq,
  getSessionForTask,
  inArray,
  isNull,
  or,
  sessions,
  sessionTasks,
  taskPullRequests,
  tasks,
} from '@roomote/db/server';
import type { CommunicationProvider } from '@roomote/types';

import {
  buildThreadReplyFooterText,
  formatMarkdownLink,
  type ThreadReplyLinkedPr,
  type ThreadReplyRunningTasks,
} from './chat-messages';
import { resolveFastSessionReplyFooterContext } from './fast-session-footer';
import {
  resolveSessionRunningTasks,
  resolveThreadReplyFooterContext,
} from './thread-reply-footer-context';

export type ThreadFooterRefreshTarget = {
  provider: CommunicationProvider | 'source-control';
  channelId: string;
  threadId: string;
};

export type ThreadFooterRefreshOutcome = 'active' | 'idle' | 'gone';

const DUE_KEY = 'thread_footer_refresh:due';

export const THREAD_FOOTER_REFRESH_ACTIVE_MS = 30_000;
export const THREAD_FOOTER_REFRESH_IDLE_MS = 5 * 60_000;
export const THREAD_FOOTER_REFRESH_CLAIM_LEASE_MS = 5 * 60_000;
export const THREAD_FOOTER_SETTLED_AFTER_MS = 6 * 60 * 60_000;

export async function scheduleThreadFooterRefresh(
  target: ThreadFooterRefreshTarget,
): Promise<void> {
  await getRedis().zadd(
    DUE_KEY,
    Date.now() + THREAD_FOOTER_REFRESH_ACTIVE_MS,
    JSON.stringify(target),
  );
}

export async function rescheduleThreadFooterRefresh(
  target: ThreadFooterRefreshTarget,
  outcome: Exclude<ThreadFooterRefreshOutcome, 'gone'>,
): Promise<void> {
  await getRedis().zadd(
    DUE_KEY,
    Date.now() +
      (outcome === 'active'
        ? THREAD_FOOTER_REFRESH_ACTIVE_MS
        : THREAD_FOOTER_REFRESH_IDLE_MS),
    JSON.stringify(target),
  );
}

export async function claimThreadFooterRefreshTargets(
  limit = 100,
): Promise<ThreadFooterRefreshTarget[]> {
  const values = (await getRedis().eval(
    `local targets = redis.call('zrangebyscore', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[3])
     for _, target in ipairs(targets) do redis.call('zadd', KEYS[1], ARGV[2], target) end
     return targets`,
    1,
    DUE_KEY,
    Date.now(),
    Date.now() + THREAD_FOOTER_REFRESH_CLAIM_LEASE_MS,
    Math.max(1, Math.min(limit, 100)),
  )) as string[];
  const targets: ThreadFooterRefreshTarget[] = [];
  for (const value of values) {
    try {
      const target = JSON.parse(value) as ThreadFooterRefreshTarget;
      if (
        !['slack', 'discord', 'teams', 'telegram', 'source-control'].includes(
          target.provider,
        ) ||
        typeof target.channelId !== 'string' ||
        typeof target.threadId !== 'string'
      )
        throw new Error('Invalid footer target');
      targets.push(target);
    } catch {
      await getRedis().zrem(DUE_KEY, value);
    }
  }
  return targets;
}

export async function forgetThreadFooterRefresh(
  target: ThreadFooterRefreshTarget,
): Promise<void> {
  await getRedis().zrem(DUE_KEY, JSON.stringify(target));
}

export function getThreadFooterNavigationUrl(footerText: string): URL | null {
  const link =
    /<([^<>|]+)\|Open in Roomote>/.exec(footerText)?.[1] ??
    /\[Open in Roomote\]\(([^()]+)\)/.exec(footerText)?.[1];
  if (!link) return null;
  try {
    const url = new URL(link.replaceAll('&amp;', '&'));
    return url.origin === new URL(Env.R_APP_URL).origin ? url : null;
  } catch {
    return null;
  }
}

export function getThreadFooterPullRequestLinks(
  footerText: string,
): ThreadReplyLinkedPr[] {
  const links: ThreadReplyLinkedPr[] = [];
  for (const match of footerText.matchAll(/<([^<>|]+)\|PR #(\d+)>/g)) {
    links.push({
      prNumber: Number(match[2]),
      prUrl: match[1]!.replaceAll('&amp;', '&'),
    });
  }
  for (const match of footerText.matchAll(/\[PR #(\d+)\]\(([^()]+)\)/g)) {
    links.push({ prNumber: Number(match[1]), prUrl: match[2]! });
  }
  return links;
}

const TERMINAL_PULL_REQUEST_STATUSES = new Set(['closed', 'merged']);

async function mergeCarriedPullRequests(
  footerText: string,
  resolved: ThreadReplyLinkedPr[],
): Promise<ThreadReplyLinkedPr[]> {
  const carried = getThreadFooterPullRequestLinks(footerText);
  if (carried.length === 0) return resolved;
  const resolvedByUrl = new Map(resolved.map((pr) => [pr.prUrl, pr]));
  const unresolved = carried.filter((pr) => !resolvedByUrl.has(pr.prUrl));
  const closed = new Set<string>();
  if (unresolved.length > 0) {
    const known = await db.query.taskPullRequests.findMany({
      columns: { prUrl: true, status: true },
      where: inArray(
        taskPullRequests.prUrl,
        unresolved.map((pr) => pr.prUrl),
      ),
    });
    for (const row of known) {
      if (row.status && TERMINAL_PULL_REQUEST_STATUSES.has(row.status))
        closed.add(row.prUrl);
    }
  }
  const merged = new Map<string, ThreadReplyLinkedPr>();
  for (const pr of carried) {
    const current = resolvedByUrl.get(pr.prUrl);
    if (current) merged.set(pr.prUrl, current);
    else if (!closed.has(pr.prUrl)) merged.set(pr.prUrl, pr);
  }
  for (const pr of resolved) {
    if (!merged.has(pr.prUrl)) merged.set(pr.prUrl, pr);
  }
  return [...merged.values()];
}

export type ThreadFooterActivity = {
  active: boolean;
  settled: boolean;
};

export function classifyThreadFooterActivity(context: {
  runningTasks?: ThreadReplyRunningTasks | null;
  livePreviewUrl?: string | null;
  sessionActivityAt?: number | null;
}): ThreadFooterActivity {
  const active = (context.runningTasks?.count ?? 0) > 0;
  const quietForMs = Date.now() - (context.sessionActivityAt ?? 0);
  return {
    active,
    settled: !active && quietForMs > THREAD_FOOTER_SETTLED_AFTER_MS,
  };
}

export type CurrentThreadFooter = ThreadFooterActivity & { text: string };

export async function resolveCurrentThreadFooter(
  provider: string,
  footerText: string,
): Promise<CurrentThreadFooter | null> {
  const url = getThreadFooterNavigationUrl(footerText);
  if (!url) return null;
  const match = /^\/(sessions|task)\/([^/]+)$/.exec(url.pathname);
  if (!match) return null;
  const id = match[2]!;
  let context: {
    runningTasks?: ThreadReplyRunningTasks | null;
    linkedPrs: ThreadReplyLinkedPr[];
    livePreviewUrl: string | null;
    webAppUrl?: string | null;
  };
  let sessionActivityAt: number | null = null;
  if (match[1] === 'sessions') {
    const session = await db.query.sessions.findFirst({
      columns: { id: true, fastConversationId: true, activityAt: true },
      where: or(eq(sessions.id, id), eq(sessions.fastConversationId, id)),
    });
    sessionActivityAt = session ? session.activityAt * 1000 : null;
    if (session && !session.fastConversationId) {
      const linkedTasks = await db
        .select({ taskId: sessionTasks.taskId })
        .from(sessionTasks)
        .innerJoin(tasks, eq(tasks.id, sessionTasks.taskId))
        .where(
          and(eq(sessionTasks.sessionId, session.id), isNull(tasks.deletedAt)),
        )
        .orderBy(asc(sessionTasks.attachedAt), asc(sessionTasks.taskId));
      const taskIds = linkedTasks.map(({ taskId }) => taskId);
      const [runningTasks, contexts] = await Promise.all([
        resolveSessionRunningTasks(session.id, taskIds),
        Promise.all(
          taskIds.map((taskId) =>
            resolveThreadReplyFooterContext({
              taskId,
              prRepo: null,
              prNumber: null,
              includeRunningTasks: false,
            }),
          ),
        ),
      ]);
      context = {
        runningTasks,
        linkedPrs: [
          ...new Map(
            contexts
              .flatMap((entry) => entry.linkedPrs)
              .map((pr) => [pr.prUrl, pr]),
          ).values(),
        ],
        livePreviewUrl:
          contexts.find((entry) => entry.livePreviewUrl)?.livePreviewUrl ??
          null,
      };
    } else {
      context = await resolveFastSessionReplyFooterContext({
        sessionId: session?.fastConversationId ?? id,
      });
    }
  } else {
    const [taskContext, session] = await Promise.all([
      resolveThreadReplyFooterContext({
        taskId: id,
        prRepo: null,
        prNumber: null,
      }),
      getSessionForTask(db, id),
    ]);
    context = taskContext;
    sessionActivityAt = session ? session.activityAt * 1000 : null;
  }
  const linkedPrs = await mergeCarriedPullRequests(
    footerText,
    context.linkedPrs,
  );
  const text = buildThreadReplyFooterText({
    taskUrl: url.toString(),
    ...context,
    linkedPrs,
    formatLink:
      provider === 'slack'
        ? (label, href) => `<${href}|${label}>`
        : formatMarkdownLink,
    ...(provider === 'discord'
      ? { formatFooterText: (text: string) => `-# ${text}` }
      : provider === 'github'
        ? { formatFooterText: (text: string) => `<sub>${text}</sub>` }
        : {}),
  });
  return {
    text,
    ...classifyThreadFooterActivity({ ...context, sessionActivityAt }),
  };
}

export async function resolveCurrentThreadFooterText(
  provider: string,
  footerText: string,
): Promise<string | null> {
  return (await resolveCurrentThreadFooter(provider, footerText))?.text ?? null;
}
