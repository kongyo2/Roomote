import {
  and,
  asc,
  db,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
  taskRuns,
  tasks,
} from '@roomote/db/server';
import {
  RunStatus,
  activeRunStatuses,
  isSnapshotResumable,
} from '@roomote/types';

const ACTIVE_TEAMS_JOB_SELECTION = {
  id: taskRuns.id,
  initiatorUserId: tasks.initiatorUserId,
  actingUserId: taskRuns.actingUserId,
  payloadKind: taskRuns.payloadKind,
  status: taskRuns.status,
  machineId: taskRuns.machineId,
  taskId: taskRuns.taskId,
  payload: taskRuns.payload,
};

const SNAPSHOT_RESUME_TEAMS_JOB_SELECTION = {
  id: taskRuns.id,
  initiatorUserId: tasks.initiatorUserId,
  actingUserId: taskRuns.actingUserId,
  payloadKind: taskRuns.payloadKind,
  status: taskRuns.status,
  taskId: taskRuns.taskId,
  payload: taskRuns.payload,
  port: taskRuns.port,
  snapshotId: taskRuns.snapshotId,
  snapshotCreatedAt: taskRuns.snapshotCreatedAt,
  vendor: taskRuns.vendor,
};

function withResolvedUserId<
  T extends { initiatorUserId: string | null; actingUserId: string | null },
>(
  row: T,
): Omit<T, 'initiatorUserId' | 'actingUserId'> & {
  userId: string | null;
} {
  const { initiatorUserId, actingUserId, ...rest } = row;

  return { ...rest, userId: initiatorUserId ?? actingUserId };
}

export function stripTeamsMessageIdSuffix(conversationId: string): string {
  const separatorIndex = conversationId.indexOf(';messageid=');

  return separatorIndex === -1
    ? conversationId
    : conversationId.slice(0, separatorIndex);
}

export function buildTeamsTaskRunMatchConditions(input: {
  conversationId: string;
  threadId?: string;
}) {
  const conversationBase = stripTeamsMessageIdSuffix(input.conversationId);
  const conversationMatch = or(
    sql`split_part(${taskRuns.payload}->>'communicationChannelId', ';messageid=', 1) = ${conversationBase}`,
    sql`split_part(${taskRuns.payload}->>'teamsConversationId', ';messageid=', 1) = ${conversationBase}`,
    sql`${taskRuns.payload}->>'teamsChannelId' = ${conversationBase}`,
  );
  const threadMatch = input.threadId
    ? or(
        sql`${taskRuns.payload}->>'communicationThreadId' = ${input.threadId}`,
        sql`${taskRuns.payload}->>'communicationMessageId' = ${input.threadId}`,
        sql`${taskRuns.payload}->>'teamsThreadId' = ${input.threadId}`,
        sql`${taskRuns.payload}->>'teamsMessageId' = ${input.threadId}`,
      )
    : undefined;
  const teamsProviderMatch = or(
    sql`${taskRuns.payload}->>'communicationProvider' = 'teams'`,
    sql`${taskRuns.payload}->>'teamsConversationId' IS NOT NULL`,
    sql`${taskRuns.payload}->>'teamsChannelId' IS NOT NULL`,
    sql`${taskRuns.payload}->>'teamsThreadId' IS NOT NULL`,
    sql`${taskRuns.payload}->>'teamsMessageId' IS NOT NULL`,
  );

  return { teamsProviderMatch, conversationMatch, threadMatch };
}

export async function findActiveTeamsTaskRun(input: {
  conversationId: string;
  threadId?: string;
}) {
  const { teamsProviderMatch, conversationMatch, threadMatch } =
    buildTeamsTaskRunMatchConditions(input);

  const [row] = await db
    .select(ACTIVE_TEAMS_JOB_SELECTION)
    .from(taskRuns)
    .innerJoin(tasks, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        teamsProviderMatch,
        conversationMatch,
        threadMatch,
        inArray(taskRuns.status, [...activeRunStatuses]),
        isNull(taskRuns.canceledAt),
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  return row ? withResolvedUserId(row) : undefined;
}

export async function findCompletedTeamsTaskRunWithSnapshot(input: {
  conversationId: string;
  threadId?: string;
}) {
  const { teamsProviderMatch, conversationMatch, threadMatch } =
    buildTeamsTaskRunMatchConditions(input);
  const [row] = await db
    .select(SNAPSHOT_RESUME_TEAMS_JOB_SELECTION)
    .from(taskRuns)
    .innerJoin(tasks, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        teamsProviderMatch,
        conversationMatch,
        threadMatch,
        inArray(taskRuns.status, [RunStatus.Completed]),
        isNull(taskRuns.canceledAt),
        isNull(tasks.deletedAt),
        sql`${taskRuns.snapshotId} IS NOT NULL`,
        sql`${taskRuns.snapshotCreatedAt} IS NOT NULL`,
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  if (
    !row?.snapshotId ||
    !isSnapshotResumable(row.snapshotCreatedAt, row.vendor)
  ) {
    return null;
  }

  return withResolvedUserId(row);
}

export async function findLatestTeamsThreadTaskRun(input: {
  conversationId: string;
  threadId: string;
}) {
  const { teamsProviderMatch, conversationMatch, threadMatch } =
    buildTeamsTaskRunMatchConditions(input);

  const [row] = await db
    .select({
      id: taskRuns.id,
      initiatorUserId: tasks.initiatorUserId,
      actingUserId: taskRuns.actingUserId,
    })
    .from(taskRuns)
    .innerJoin(tasks, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        teamsProviderMatch,
        conversationMatch,
        threadMatch,
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(desc(taskRuns.createdAt))
    .limit(1);

  return row ? withResolvedUserId(row) : undefined;
}

export async function findTaskBackedTeamsAutomationReportRun(input: {
  conversationId: string;
  threadId: string;
}) {
  const { teamsProviderMatch, conversationMatch, threadMatch } =
    buildTeamsTaskRunMatchConditions(input);
  const [row] = await db
    .select({
      id: taskRuns.id,
      initiatorUserId: tasks.initiatorUserId,
      actingUserId: taskRuns.actingUserId,
    })
    .from(taskRuns)
    .innerJoin(tasks, eq(taskRuns.taskId, tasks.id))
    .where(
      and(
        teamsProviderMatch,
        conversationMatch,
        threadMatch,
        eq(tasks.initiatorKind, 'automation'),
        isNull(taskRuns.canceledAt),
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(asc(taskRuns.createdAt))
    .limit(1);

  return row ? withResolvedUserId(row) : undefined;
}
