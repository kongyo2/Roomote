import {
  and,
  attachCanonicalPrReviewActionMessage,
  claimCanonicalPrReviewAction,
  completeCanonicalPrReviewActionDispatch,
  db,
  eq,
  findPrReviewAutoPreference,
  retireCanonicalPrReviewActionsForDestination,
  retireCanonicalPrReviewActionsForPullRequest,
  slackInstallations,
  upsertPrReviewAutoPreference,
} from '@roomote/db/server';
import { getRedis } from '@roomote/redis';
import {
  buildResolvedSlackPrReviewMessageBlocks,
  SlackNotifier,
} from '@roomote/slack';
import {
  getThreadReplyFooterRecord,
  setThreadReplyFooterRecord,
  withThreadReplyFooterLock,
} from '@roomote/communication';
import type { SourceControlProvider } from '@roomote/types';

import { getCommunicationProviderAdapter } from '../communication-providers';

export type PrReviewActionProvider = 'slack' | 'discord' | 'telegram';

const PR_REVIEW_ACTION_PREFIX = 'pr-review-action:';
const PR_REVIEW_ACTION_ORDER_KEY = `${PR_REVIEW_ACTION_PREFIX}order`;
const PR_REVIEW_ACTION_TTL_SECONDS = 7 * 24 * 60 * 60;

const SET_PENDING_PR_REVIEW_ACTION_LUA = `
if redis.call('exists', KEYS[1]) == 1 then return 0 end
local pending = cjson.decode(ARGV[1])
pending.createdOrder = redis.call('incr', KEYS[3])
redis.call('set', KEYS[1], cjson.encode(pending), 'EX', ARGV[2])
redis.call('sadd', KEYS[2], pending.nonce)
redis.call('expire', KEYS[2], ARGV[2])
return 1
`;

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export interface PendingPrReviewAction {
  nonce: string;
  createdOrder?: number;
  provider: PrReviewActionProvider;
  slackTeamId?: string;
  taskId: string;
  repository: string;
  prNumber: number;
  prUrl: string;
  channelId: string;
  threadId: string | null;
  followUpPrompt: string;
  messageId?: string | null;
  canonicalDeliveryId?: string;
}

const CLAIM_PR_REVIEW_ACTION_LUA = `
local val = redis.call('get', KEYS[1])
if not val then return nil end
if ARGV[1] ~= '' then
  local pending = cjson.decode(val)
  if pending.provider == 'slack' then
    if pending.slackTeamId and pending.slackTeamId ~= ARGV[1] then return nil end
    if not pending.slackTeamId and ARGV[2] ~= '1' then return nil end
  end
end
local pending = cjson.decode(val)
if pending.retired then return nil end
if pending.messageId then
  redis.call('del', KEYS[1])
else
  pending.retired = true
  redis.call('set', KEYS[1], cjson.encode(pending), 'KEEPTTL')
end
return val
`;

const ATTACH_PR_REVIEW_ACTION_MESSAGE_LUA = `
local val = redis.call('get', KEYS[1])
if not val then return {0} end
local pending = cjson.decode(val)
pending.messageId = ARGV[1]
if pending.retired then
  redis.call('del', KEYS[1])
  redis.call('srem', KEYS[2], pending.nonce)
  return {1, cjson.encode(pending)}
end
redis.call('set', KEYS[1], cjson.encode(pending), 'KEEPTTL')
local nonces = redis.call('smembers', KEYS[2])
local function sameContext(prior)
  local sameSlackTeam = (prior.slackTeamId == pending.slackTeamId)
    or (not prior.slackTeamId and not pending.slackTeamId)
  return prior.repository == pending.repository
    and prior.prNumber == pending.prNumber
    and sameSlackTeam
end
for _, nonce in ipairs(nonces) do
  if nonce ~= pending.nonce then
    local previous = redis.call('get', ARGV[2] .. nonce)
    if previous then
      local prior = cjson.decode(previous)
      local priorCreatedOrder = prior.createdOrder or 0
      local pendingCreatedOrder = pending.createdOrder or 0
      if sameContext(prior)
        and priorCreatedOrder > pendingCreatedOrder then
        redis.call('del', KEYS[1])
        redis.call('srem', KEYS[2], pending.nonce)
        return {1, cjson.encode(pending)}
      end
    end
  end
end
local claimed = {}
for _, nonce in ipairs(nonces) do
  if nonce ~= pending.nonce then
    local previousKey = ARGV[2] .. nonce
    local previous = redis.call('get', previousKey)
    if previous then
      local prior = cjson.decode(previous)
      if sameContext(prior) then
        redis.call('srem', KEYS[2], nonce)
        if prior.messageId then
          redis.call('del', previousKey)
          table.insert(claimed, previous)
        else
          prior.retired = true
          redis.call('set', previousKey, cjson.encode(prior), 'KEEPTTL')
        end
      end
    end
  end
end
table.insert(claimed, 1, 1)
return claimed
`;

const CLAIM_PR_REVIEW_ACTIONS_FOR_THREAD_LUA = `
local nonces = redis.call('smembers', KEYS[1])
if #nonces == 0 then return {} end
redis.call('del', KEYS[1])
local claimed = {}
for _, nonce in ipairs(nonces) do
  local actionKey = ARGV[1] .. nonce
  local val = redis.call('get', actionKey)
  if val then
    local pending = cjson.decode(val)
    if pending.messageId then
      redis.call('del', actionKey)
      table.insert(claimed, val)
    else
      pending.retired = true
      redis.call('set', actionKey, cjson.encode(pending), 'KEEPTTL')
    end
  end
end
return claimed
`;

const RETIRE_LEGACY_PR_REVIEW_ACTIONS_FOR_CONTEXT_LUA = `
local context = cjson.decode(ARGV[2])
local nonces = redis.call('smembers', KEYS[1])
local retired = {}
for _, nonce in ipairs(nonces) do
  local actionKey = ARGV[1] .. nonce
  local val = redis.call('get', actionKey)
  if val then
    local pending = cjson.decode(val)
    local sameSlackTeam = (pending.slackTeamId == context.slackTeamId)
      or (not pending.slackTeamId and not context.slackTeamId)
    if pending.repository == context.repository
      and pending.prNumber == context.prNumber
      and sameSlackTeam then
      redis.call('srem', KEYS[1], nonce)
      if pending.messageId then
        redis.call('del', actionKey)
        table.insert(retired, val)
      else
        pending.retired = true
        redis.call('set', actionKey, cjson.encode(pending), 'KEEPTTL')
      end
    end
  end
end
return retired
`;

function getPrReviewActionKey(nonce: string): string {
  return `${PR_REVIEW_ACTION_PREFIX}${nonce}`;
}

function getPrReviewActionThreadKey(input: {
  provider: PrReviewActionProvider;
  slackTeamId?: string;
  channelId: string;
  threadId: string | null;
}): string {
  if (input.provider !== 'slack' || !input.slackTeamId) {
    return `${PR_REVIEW_ACTION_PREFIX}thread:${input.provider}:${input.channelId}:${input.threadId ?? '-'}`;
  }

  return `${PR_REVIEW_ACTION_PREFIX}thread:${input.provider}:${input.slackTeamId}:${input.channelId}:${input.threadId ?? '-'}`;
}

export async function setPendingPrReviewAction(
  pending: PendingPrReviewAction,
): Promise<void> {
  if (pending.canonicalDeliveryId) {
    return;
  }
  const redis = getRedis();
  const threadKey = getPrReviewActionThreadKey(pending);

  await redis.eval(
    SET_PENDING_PR_REVIEW_ACTION_LUA,
    3,
    getPrReviewActionKey(pending.nonce),
    threadKey,
    PR_REVIEW_ACTION_ORDER_KEY,
    JSON.stringify(pending),
    String(PR_REVIEW_ACTION_TTL_SECONDS),
  );
}

export async function attachPendingPrReviewActionMessage(
  nonce: string,
  messageId: string,
  options: { leaseToken?: string; context?: PendingPrReviewAction } = {},
): Promise<boolean> {
  const result = await attachPendingPrReviewActionMessageWithRetirement(
    nonce,
    messageId,
    options,
  );
  return result.attached;
}

export async function attachPendingPrReviewActionMessageWithRetirement(
  nonce: string,
  messageId: string,
  options: { leaseToken?: string; context?: PendingPrReviewAction } = {},
): Promise<{
  attached: boolean;
  superseded: PendingPrReviewAction[];
}> {
  if (
    isUuid(nonce) &&
    options.leaseToken &&
    (await attachCanonicalPrReviewActionMessage(
      nonce,
      messageId,
      options.leaseToken,
    ))
  ) {
    const superseded = options.context
      ? await retireLegacyPrReviewActionsForContext(options.context)
      : [];
    return { attached: true, superseded };
  }

  const redis = getRedis();
  const rawPending = await redis.get(getPrReviewActionKey(nonce));
  if (!rawPending) return { attached: false, superseded: [] };

  let pending: PendingPrReviewAction;
  try {
    pending = JSON.parse(rawPending) as PendingPrReviewAction;
  } catch {
    return { attached: false, superseded: [] };
  }

  const rawClaims = await redis.eval(
    ATTACH_PR_REVIEW_ACTION_MESSAGE_LUA,
    2,
    getPrReviewActionKey(nonce),
    getPrReviewActionThreadKey(pending),
    messageId,
    PR_REVIEW_ACTION_PREFIX,
  );

  const values = Array.isArray(rawClaims) ? rawClaims : [];
  const attached = values[0] === 1;
  const superseded: PendingPrReviewAction[] = [];
  for (const raw of values.slice(1)) {
    if (typeof raw !== 'string') continue;
    try {
      superseded.push(JSON.parse(raw) as PendingPrReviewAction);
    } catch {
      // Malformed record; skip.
    }
  }
  return { attached, superseded };
}

async function retireLegacyPrReviewActionsForContext(
  context: PendingPrReviewAction,
): Promise<PendingPrReviewAction[]> {
  const redis = getRedis();
  const rawRetired = await redis.eval(
    RETIRE_LEGACY_PR_REVIEW_ACTIONS_FOR_CONTEXT_LUA,
    1,
    getPrReviewActionThreadKey(context),
    PR_REVIEW_ACTION_PREFIX,
    JSON.stringify(context),
  );
  const retired: PendingPrReviewAction[] = [];
  for (const raw of Array.isArray(rawRetired) ? rawRetired : []) {
    if (typeof raw !== 'string') continue;
    try {
      retired.push(JSON.parse(raw) as PendingPrReviewAction);
    } catch {
      // Malformed record; skip.
    }
  }
  return retired;
}

export type RetirablePrReviewActionMessage = Pick<
  PendingPrReviewAction,
  'provider' | 'slackTeamId' | 'channelId' | 'threadId' | 'messageId'
> & {
  messageText?: string;
};

export async function retirePrReviewActionMessagesBestEffort(
  pendingActions: RetirablePrReviewActionMessage[],
  options?: { resolution?: string },
): Promise<void> {
  for (const pending of pendingActions) {
    if (!pending.messageId) continue;

    try {
      if (pending.provider === 'slack') {
        if (!pending.threadId) continue;
        const installation = await db.query.slackInstallations.findFirst({
          where: pending.slackTeamId
            ? and(
                eq(slackInstallations.teamId, pending.slackTeamId),
                eq(slackInstallations.isActive, true),
              )
            : eq(slackInstallations.isActive, true),
          columns: { botAccessToken: true },
        });
        if (!installation?.botAccessToken) continue;

        const slack = new SlackNotifier(installation.botAccessToken);
        const blocks = await slack.getMessageBlocks({
          channel: pending.channelId,
          messageTs: pending.messageId,
          threadTs: pending.threadId,
        });
        await slack.updateMessage({
          channel: pending.channelId,
          ts: pending.messageId,
          message: {
            blocks: buildResolvedSlackPrReviewMessageBlocks(blocks),
          },
        });
        continue;
      }

      const adapter = await getCommunicationProviderAdapter(pending.provider);
      if (!adapter) continue;

      if (pending.provider === 'discord' && adapter.provider === 'discord') {
        const channelId = pending.threadId ?? pending.channelId;
        const message = await adapter.getMessage({
          channelId,
          messageId: pending.messageId,
        });
        if (message) {
          await adapter.editMessage({
            channelId,
            messageId: pending.messageId,
            text: message.text,
          });
        }
      } else if (
        pending.provider === 'telegram' &&
        adapter.provider === 'telegram'
      ) {
        const footerThreadId = pending.threadId ?? 'root';
        const messageId = pending.messageId;
        await withThreadReplyFooterLock({
          lockKey: `telegram:thread_reply_footer_lock:${pending.channelId}:${footerThreadId}`,
          fn: async (assertLock, lock) => {
            const footer = await getThreadReplyFooterRecord(
              'telegram',
              pending.channelId,
              footerThreadId,
            );
            const matchingFooter =
              footer?.messageId === messageId ? footer : null;
            await assertLock();
            if (matchingFooter) {
              const { buttons: _buttons, ...withoutButtons } = matchingFooter;
              const nextFooter = options?.resolution
                ? {
                    ...withoutButtons,
                    textWithoutFooter: [
                      withoutButtons.textWithoutFooter,
                      `_${options.resolution}_`,
                    ]
                      .filter(Boolean)
                      .join('\n\n'),
                  }
                : withoutButtons;
              await setThreadReplyFooterRecord(
                'telegram',
                pending.channelId,
                footerThreadId,
                nextFooter,
                { keepTtl: true, lock },
              );
            }
            const originalText =
              matchingFooter?.textWithoutFooter ?? pending.messageText;
            if (options?.resolution && originalText !== undefined) {
              await adapter.editMessageText({
                channelId: pending.channelId,
                messageId,
                text: [originalText, `_${options.resolution}_`]
                  .filter(Boolean)
                  .join('\n\n'),
                textFormat: 'markdown',
                ...(matchingFooter?.refresh
                  ? { footerText: matchingFooter.refresh.footerText }
                  : {}),
              });
              return;
            }
            await adapter.editMessageReplyMarkup({
              channelId: pending.channelId,
              messageId,
            });
          },
        });
      }
    } catch (error) {
      console.warn(
        `[PrReviewAction] Failed to retire superseded ${pending.provider} message ${pending.messageId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

export async function retirePendingPrReviewActionsForPullRequest(input: {
  sourceControlProvider: SourceControlProvider;
  repository: string;
  prNumber: number;
  currentHeadSha: string;
}): Promise<void> {
  const pending = (
    await retireCanonicalPrReviewActionsForPullRequest(input)
  ).flatMap((action) =>
    action?.provider &&
    action.provider !== 'teams' &&
    action.channelId &&
    action.followUpPrompt
      ? [
          {
            provider: action.provider,
            ...(action.provider === 'slack' && action.slackTeamId
              ? { slackTeamId: action.slackTeamId }
              : {}),
            channelId: action.channelId,
            threadId: action.threadId,
            messageId: action.messageId,
          } satisfies RetirablePrReviewActionMessage,
        ]
      : [],
  );

  await retirePrReviewActionMessagesBestEffort(pending);
}

export async function claimPendingPrReviewAction(
  nonce: string,
  options: {
    expectedSlackTeamId?: string;
    choice?: 'yes' | 'auto' | 'dismiss';
    actingUserId?: string;
  } = {},
): Promise<PendingPrReviewAction | null> {
  const canonical = isUuid(nonce)
    ? await claimCanonicalPrReviewAction({
        deliveryId: nonce,
        choice: options.choice ?? 'yes',
        actingUserId: options.actingUserId,
        expectedSlackTeamId: options.expectedSlackTeamId,
      })
    : null;
  if (
    canonical?.provider &&
    canonical.provider !== 'teams' &&
    canonical.taskId &&
    canonical.channelId &&
    canonical.followUpPrompt
  ) {
    return {
      nonce,
      canonicalDeliveryId: nonce,
      provider: canonical.provider,
      ...(canonical.provider === 'slack' && canonical.slackTeamId
        ? { slackTeamId: canonical.slackTeamId }
        : {}),
      taskId: canonical.taskId,
      repository: canonical.repository,
      prNumber: canonical.prNumber,
      prUrl: canonical.prUrl,
      channelId: canonical.channelId,
      threadId: canonical.threadId,
      followUpPrompt: canonical.followUpPrompt,
      messageId: canonical.messageId,
    };
  }

  const redis = getRedis();
  let allowLegacySlackRecord = false;

  if (options.expectedSlackTeamId) {
    const rawPending = await redis.get(getPrReviewActionKey(nonce));

    try {
      const pending = rawPending
        ? (JSON.parse(rawPending) as PendingPrReviewAction)
        : null;

      if (pending?.provider === 'slack' && !pending.slackTeamId) {
        allowLegacySlackRecord = await isOnlyActiveSlackWorkspace(
          options.expectedSlackTeamId,
        );
      }
    } catch {
      return null;
    }
  }

  const raw = await redis.eval(
    CLAIM_PR_REVIEW_ACTION_LUA,
    1,
    getPrReviewActionKey(nonce),
    options.expectedSlackTeamId ?? '',
    allowLegacySlackRecord ? '1' : '0',
  );

  if (typeof raw !== 'string') {
    return null;
  }

  try {
    const pending = JSON.parse(raw) as PendingPrReviewAction;

    await redis
      .srem(getPrReviewActionThreadKey(pending), nonce)
      .catch(() => undefined);

    return pending;
  } catch {
    return null;
  }
}

export async function completePendingPrReviewActionDispatch(
  pending: PendingPrReviewAction,
  runId: number,
): Promise<void> {
  if (!pending.canonicalDeliveryId) return;
  await completeCanonicalPrReviewActionDispatch({
    deliveryId: pending.canonicalDeliveryId,
    runId,
  });
}

async function isOnlyActiveSlackWorkspace(teamId: string): Promise<boolean> {
  const installations = await db.query.slackInstallations.findMany({
    where: eq(slackInstallations.isActive, true),
    columns: { teamId: true },
    limit: 2,
  });

  return installations.length === 1 && installations[0]?.teamId === teamId;
}

export async function claimPendingPrReviewActionsForThread(input: {
  provider: PrReviewActionProvider;
  slackTeamId?: string;
  channelId: string;
  threadId: string | null;
}): Promise<PendingPrReviewAction[]> {
  const canonical = (
    await retireCanonicalPrReviewActionsForDestination(input)
  ).flatMap((action) =>
    action?.provider &&
    action.provider !== 'teams' &&
    action.taskId &&
    action.channelId &&
    action.followUpPrompt
      ? [
          {
            nonce: action.deliveryId,
            canonicalDeliveryId: action.deliveryId,
            provider: action.provider,
            ...(action.provider === 'slack' && action.slackTeamId
              ? { slackTeamId: action.slackTeamId }
              : {}),
            taskId: action.taskId,
            repository: action.repository,
            prNumber: action.prNumber,
            prUrl: action.prUrl,
            channelId: action.channelId,
            threadId: action.threadId,
            followUpPrompt: action.followUpPrompt,
            messageId: action.messageId,
          } satisfies PendingPrReviewAction,
        ]
      : [],
  );
  const redis = getRedis();
  const threadKeys = [getPrReviewActionThreadKey(input)];

  if (
    input.provider === 'slack' &&
    input.slackTeamId &&
    (await isOnlyActiveSlackWorkspace(input.slackTeamId))
  ) {
    threadKeys.push(
      getPrReviewActionThreadKey({ ...input, slackTeamId: undefined }),
    );
  }

  const claimed: PendingPrReviewAction[] = [];

  for (const threadKey of threadKeys) {
    const rawClaims = await redis.eval(
      CLAIM_PR_REVIEW_ACTIONS_FOR_THREAD_LUA,
      1,
      threadKey,
      PR_REVIEW_ACTION_PREFIX,
    );

    for (const raw of Array.isArray(rawClaims) ? rawClaims : []) {
      if (typeof raw !== 'string') {
        continue;
      }

      try {
        claimed.push(JSON.parse(raw) as PendingPrReviewAction);
      } catch {
        // Malformed record; skip.
      }
    }
  }

  return [...canonical, ...claimed];
}

export async function enableAutoHandlePrReviewFeedback(input: {
  taskId: string;
  repository: string;
  prNumber: number;
  userId: string;
  sourceControlProvider?: SourceControlProvider;
  host?: string | null;
  repositoryId?: string | null;
  sourceDestinationKey?: string | null;
}): Promise<void> {
  await upsertPrReviewAutoPreference({
    sourceControlProvider: input.sourceControlProvider ?? 'github',
    host: input.host,
    repositoryId: input.repositoryId,
    repository: input.repository,
    prNumber: input.prNumber,
    enabledByUserId: input.userId,
    sourceTaskId: input.taskId,
    sourceDestinationKey: input.sourceDestinationKey,
  });
}

export async function findAutoHandlePrReviewFeedbackPreference(input: {
  sourceControlProvider: SourceControlProvider;
  host?: string | null;
  repositoryId?: string | null;
  repository: string;
  prNumber: number;
}): Promise<{
  taskId: string;
  userId: string;
  destinationKey: string | null;
} | null> {
  const preference = await findPrReviewAutoPreference(input);
  return preference;
}
