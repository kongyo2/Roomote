import { createHash } from 'node:crypto';

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  IntegrationToolApprovalMetadata,
  IntegrationToolAutoEvaluation,
  IntegrationToolPolicyMetadata,
  IntegrationToolPolicyMode,
  IntegrationToolSessionOverrideMetadata,
  IntegrationToolSessionOverrideMode,
} from '@roomote/types';
import {
  redactIntegrationToolArgs,
  expandRenamedIntegrationToolPolicies,
  getIntegrationMcpToolAliases,
} from '@roomote/types';

import { db, type DatabaseOrTransaction } from '../db';
import {
  integrationToolApprovalRequests,
  integrationToolAutoEvaluations,
  integrationToolPolicies,
  integrationToolUserPolicies,
  integrationToolSessionOverrides,
  sessions,
  users,
} from '../schema';

export const INTEGRATION_TOOL_APPROVAL_WINDOW_MINUTES = 10;

export class IntegrationToolApprovalUnavailableError extends Error {
  readonly reason: 'owner_not_found' | 'approval_not_found' | 'write_failed';

  constructor(reason: IntegrationToolApprovalUnavailableError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function fingerprintIntegrationToolCall(input: {
  integrationId: string;
  toolName: string;
  args: unknown;
}): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(input)))
    .digest('hex');
}

export { redactIntegrationToolArgs } from '@roomote/types';

type IntegrationToolPolicyRow = typeof integrationToolPolicies.$inferSelect;
type IntegrationToolApprovalRow =
  typeof integrationToolApprovalRequests.$inferSelect;

function policyMetadata(
  row: Pick<
    IntegrationToolPolicyRow,
    'id' | 'integrationId' | 'toolName' | 'mode' | 'updatedAt' | 'createdAt'
  >,
): IntegrationToolPolicyMetadata {
  return {
    policyId: row.id,
    integrationId: row.integrationId,
    toolName: row.toolName,
    mode: row.mode,
    updatedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function approvalMetadata(
  row: IntegrationToolApprovalRow,
): IntegrationToolApprovalMetadata {
  return {
    approvalId: row.id,
    integrationId: row.integrationId,
    toolName: row.toolName,
    argsSummary: row.argsSummary,
    status: row.status,
    taskId: row.taskId,
    ...(row.autoEvaluation ? { autoEvaluation: row.autoEvaluation } : {}),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function deploymentPolicyStore(updatedByUserId?: string) {
  const table = integrationToolPolicies;
  return {
    table,
    owns: undefined,
    conflictTarget: [table.integrationId, table.toolName],
    ownValues: updatedByUserId ? { updatedByUserId } : {},
    keyValues: {},
  };
}

function userPolicyStore(userId: string) {
  const table = integrationToolUserPolicies;
  return {
    table,
    owns: eq(table.userId, userId),
    conflictTarget: [table.userId, table.integrationId, table.toolName],
    ownValues: {},
    keyValues: { userId },
  };
}

type PolicyStore =
  | ReturnType<typeof deploymentPolicyStore>
  | ReturnType<typeof userPolicyStore>;

async function listPolicies(
  store: PolicyStore,
): Promise<IntegrationToolPolicyMetadata[]> {
  const { table } = store;
  const rows = await db
    .select()
    .from(table as typeof integrationToolPolicies)
    .where(store.owns)
    .orderBy(table.integrationId, table.toolName);
  return expandRenamedIntegrationToolPolicies(rows.map(policyMetadata));
}

async function upsertPolicy(
  store: PolicyStore,
  input: {
    integrationId: string;
    toolName: string;
    mode: IntegrationToolPolicyMode;
  },
): Promise<void> {
  if (
    getIntegrationMcpToolAliases(input.integrationId, input.toolName).length > 1
  ) {
    return upsertPolicies(store, { ...input, toolNames: [input.toolName] });
  }
  const table = store.table as typeof integrationToolPolicies;
  if (input.mode === 'allow') {
    await db
      .delete(table)
      .where(
        and(
          store.owns,
          eq(table.integrationId, input.integrationId),
          eq(table.toolName, input.toolName),
        ),
      );
    return;
  }
  const changes = {
    mode: input.mode,
    ...store.ownValues,
    updatedAt: sql`clock_timestamp()`,
  };
  await db
    .insert(table)
    .values({
      ...store.keyValues,
      integrationId: input.integrationId,
      toolName: input.toolName,
      ...changes,
    })
    .onConflictDoUpdate({ target: store.conflictTarget, set: changes });
}

async function upsertPolicies(
  store: PolicyStore,
  input: {
    integrationId: string;
    toolNames: string[];
    mode: IntegrationToolPolicyMode;
  },
): Promise<void> {
  const toolNames = [
    ...new Set(
      input.toolNames.flatMap((name) => [
        ...getIntegrationMcpToolAliases(input.integrationId, name),
      ]),
    ),
  ];
  if (toolNames.length === 0) return;

  const table = store.table as typeof integrationToolPolicies;
  if (input.mode === 'allow') {
    await db
      .delete(table)
      .where(
        and(
          store.owns,
          eq(table.integrationId, input.integrationId),
          inArray(table.toolName, toolNames),
        ),
      );
    return;
  }

  const changes = {
    mode: input.mode,
    ...store.ownValues,
    updatedAt: sql`clock_timestamp()`,
  };
  await db
    .insert(table)
    .values(
      toolNames.map((toolName) => ({
        ...store.keyValues,
        integrationId: input.integrationId,
        toolName,
        ...changes,
      })),
    )
    .onConflictDoUpdate({ target: store.conflictTarget, set: changes });
}

export function listIntegrationToolPolicies() {
  return listPolicies(deploymentPolicyStore());
}

export function upsertIntegrationToolPolicy(input: {
  integrationId: string;
  toolName: string;
  mode: IntegrationToolPolicyMode;
  updatedByUserId: string;
}) {
  return upsertPolicy(deploymentPolicyStore(input.updatedByUserId), input);
}

export function upsertIntegrationToolPolicies(input: {
  integrationId: string;
  toolNames: string[];
  mode: IntegrationToolPolicyMode;
  updatedByUserId: string;
}) {
  return upsertPolicies(deploymentPolicyStore(input.updatedByUserId), input);
}

export function listIntegrationToolUserPolicies(userId: string) {
  return listPolicies(userPolicyStore(userId));
}

export function upsertIntegrationToolUserPolicy(input: {
  userId: string;
  integrationId: string;
  toolName: string;
  mode: IntegrationToolPolicyMode;
}) {
  return upsertPolicy(userPolicyStore(input.userId), input);
}

export function upsertIntegrationToolUserPolicies(input: {
  userId: string;
  integrationId: string;
  toolNames: string[];
  mode: IntegrationToolPolicyMode;
}) {
  return upsertPolicies(userPolicyStore(input.userId), input);
}

async function requireSessionOwner(
  tx: DatabaseOrTransaction,
  context: { sessionId: string; userId: string },
) {
  const [owner] = await tx
    .select({ id: users.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.ownerUserId))
    .where(eq(sessions.id, context.sessionId))
    .for('share');
  if (!owner || owner.id !== context.userId) {
    throw new IntegrationToolApprovalUnavailableError('owner_not_found');
  }
  return owner;
}

export async function insertIntegrationToolApproval(
  context: { sessionId: string; userId: string },
  input: {
    integrationId: string;
    toolName: string;
    nativeRequestId: string;
    argsFingerprint: string;
    argsSummary: unknown;
    taskId?: string;
    autoEvaluation?: IntegrationToolAutoEvaluation;
  },
): Promise<IntegrationToolApprovalMetadata> {
  return db.transaction(async (tx) => {
    const owner = await requireSessionOwner(tx, context);
    const pendingWhere = and(
      eq(integrationToolApprovalRequests.sessionId, context.sessionId),
      eq(
        integrationToolApprovalRequests.nativeRequestId,
        input.nativeRequestId,
      ),
      eq(integrationToolApprovalRequests.status, 'pending'),
    );
    const [existing] = await tx
      .select()
      .from(integrationToolApprovalRequests)
      .where(pendingWhere)
      .for('share')
      .limit(1);
    if (existing) return approvalMetadata(existing);
    const [row] = await tx
      .insert(integrationToolApprovalRequests)
      .values({
        sessionId: context.sessionId,
        requesterUserId: owner.id,
        taskId: input.taskId ?? null,
        autoEvaluation: input.autoEvaluation ?? null,
        integrationId: input.integrationId,
        toolName: input.toolName,
        nativeRequestId: input.nativeRequestId,
        argsFingerprint: input.argsFingerprint,
        argsSummary: redactIntegrationToolArgs(input.argsSummary ?? {}),
        expiresAt: sql`clock_timestamp() + ${INTEGRATION_TOOL_APPROVAL_WINDOW_MINUTES} * interval '1 minute'`,
      })
      .onConflictDoNothing({
        target: [
          integrationToolApprovalRequests.sessionId,
          integrationToolApprovalRequests.nativeRequestId,
        ],
        where: sql`status = 'pending'`,
      })
      .returning();
    if (!row) {
      const [winner] = await tx
        .select()
        .from(integrationToolApprovalRequests)
        .where(pendingWhere)
        .limit(1);
      if (!winner) {
        throw new IntegrationToolApprovalUnavailableError('write_failed');
      }
      return approvalMetadata(winner);
    }
    return approvalMetadata(row);
  });
}

export async function listPendingIntegrationToolApprovals(context: {
  sessionId: string;
  userId: string;
}): Promise<IntegrationToolApprovalMetadata[]> {
  const rows = await db
    .select()
    .from(integrationToolApprovalRequests)
    .where(
      and(
        eq(integrationToolApprovalRequests.sessionId, context.sessionId),
        eq(integrationToolApprovalRequests.requesterUserId, context.userId),
        eq(integrationToolApprovalRequests.status, 'pending'),
        gt(integrationToolApprovalRequests.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .orderBy(integrationToolApprovalRequests.createdAt);
  return rows.map(approvalMetadata);
}

function decidedCallScope(taskId: string | undefined): SQL | undefined {
  return taskId
    ? or(
        isNull(integrationToolApprovalRequests.taskId),
        eq(integrationToolApprovalRequests.taskId, taskId),
      )
    : isNull(integrationToolApprovalRequests.taskId);
}

export async function listRecentIntegrationToolApprovalOutcomes(context: {
  sessionId: string;
  userId: string;
  taskId?: string;
}): Promise<
  Array<{
    integrationId: string;
    toolName: string;
    outcome: 'approved' | 'rejected';
    arguments: unknown;
  }>
> {
  const rows = await db
    .select({
      integrationId: integrationToolApprovalRequests.integrationId,
      toolName: integrationToolApprovalRequests.toolName,
      status: integrationToolApprovalRequests.status,
      argsSummary: integrationToolApprovalRequests.argsSummary,
    })
    .from(integrationToolApprovalRequests)
    .where(
      and(
        eq(integrationToolApprovalRequests.sessionId, context.sessionId),
        eq(integrationToolApprovalRequests.requesterUserId, context.userId),
        eq(integrationToolApprovalRequests.decidedByUserId, context.userId),
        decidedCallScope(context.taskId),
        inArray(integrationToolApprovalRequests.status, [
          'consumed',
          'rejected',
        ]),
      ),
    )
    .orderBy(desc(integrationToolApprovalRequests.decidedAt))
    .limit(6);

  return rows.map((row) => ({
    integrationId: row.integrationId,
    toolName: row.toolName,
    outcome: row.status === 'rejected' ? 'rejected' : 'approved',
    arguments: row.argsSummary,
  }));
}

export async function hasRejectedIntegrationToolInSession(context: {
  sessionId: string;
  userId: string;
  integrationId: string;
  toolName: string;
  taskId?: string;
}): Promise<boolean> {
  const [row] = await db
    .select({ id: integrationToolApprovalRequests.id })
    .from(integrationToolApprovalRequests)
    .where(
      and(
        eq(integrationToolApprovalRequests.sessionId, context.sessionId),
        eq(integrationToolApprovalRequests.requesterUserId, context.userId),
        eq(integrationToolApprovalRequests.decidedByUserId, context.userId),
        decidedCallScope(context.taskId),
        eq(
          integrationToolApprovalRequests.integrationId,
          context.integrationId,
        ),
        inArray(integrationToolApprovalRequests.toolName, [
          ...getIntegrationMcpToolAliases(
            context.integrationId,
            context.toolName,
          ),
        ]),
        eq(integrationToolApprovalRequests.status, 'rejected'),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function getIntegrationToolApproval(
  approvalId: string,
  database: DatabaseOrTransaction = db,
): Promise<IntegrationToolApprovalRow | undefined> {
  return database.query.integrationToolApprovalRequests.findFirst({
    where: eq(integrationToolApprovalRequests.id, approvalId),
  });
}

async function lockToolRejections(
  tx: DatabaseOrTransaction,
  tool: { sessionId: string; integrationId: string; toolName: string },
): Promise<void> {
  for (const toolName of [
    ...getIntegrationMcpToolAliases(tool.integrationId, tool.toolName),
  ].sort()) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`integration-tool-rejection:${tool.sessionId}:${tool.integrationId}:${toolName}`}, 0))`,
    );
  }
}

export async function decideIntegrationToolApproval(
  context: { sessionId: string; userId: string },
  input: {
    approvalId: string;
    decision: 'approved' | 'approved_for_session' | 'rejected';
  },
): Promise<IntegrationToolApprovalMetadata> {
  return db.transaction(async (tx) => {
    if (input.decision === 'rejected') {
      const [target] = await tx
        .select({
          integrationId: integrationToolApprovalRequests.integrationId,
          toolName: integrationToolApprovalRequests.toolName,
        })
        .from(integrationToolApprovalRequests)
        .where(
          and(
            eq(integrationToolApprovalRequests.id, input.approvalId),
            eq(integrationToolApprovalRequests.sessionId, context.sessionId),
          ),
        );
      if (target) {
        await lockToolRejections(tx, {
          sessionId: context.sessionId,
          ...target,
        });
      }
    }
    const [row] = await tx
      .update(integrationToolApprovalRequests)
      .set({
        status: input.decision === 'rejected' ? 'rejected' : 'approved',
        decidedByUserId: context.userId,
        decidedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(integrationToolApprovalRequests.id, input.approvalId),
          eq(integrationToolApprovalRequests.sessionId, context.sessionId),
          eq(integrationToolApprovalRequests.requesterUserId, context.userId),
          eq(integrationToolApprovalRequests.status, 'pending'),
          gt(integrationToolApprovalRequests.expiresAt, sql`clock_timestamp()`),
        ),
      )
      .returning();
    if (!row) {
      throw new IntegrationToolApprovalUnavailableError('approval_not_found');
    }
    if (input.decision === 'approved_for_session') {
      await upsertSessionOverride(tx, {
        sessionId: context.sessionId,
        integrationId: row.integrationId,
        toolName: row.toolName,
        mode: 'allow',
        setByUserId: context.userId,
      });
    }
    return approvalMetadata(row);
  });
}

async function claimApprovedIntegrationToolApproval(
  input: { approvalId: string; requesterUserId: string },
  claimedStatus: 'consumed' | 'auto_approved',
  guard?: {
    lock: (tx: DatabaseOrTransaction) => Promise<void>;
    condition: SQL;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await guard?.lock(tx);
    const [row] = await tx
      .update(integrationToolApprovalRequests)
      .set({ status: claimedStatus })
      .where(
        and(
          eq(integrationToolApprovalRequests.id, input.approvalId),
          eq(
            integrationToolApprovalRequests.requesterUserId,
            input.requesterUserId,
          ),
          eq(integrationToolApprovalRequests.status, 'approved'),
          guard?.condition,
        ),
      )
      .returning({ id: integrationToolApprovalRequests.id });
    return Boolean(row);
  });
}

export async function markIntegrationToolApprovalConsumed(input: {
  approvalId: string;
  requesterUserId: string;
}): Promise<boolean> {
  return claimApprovedIntegrationToolApproval(input, 'consumed');
}

export async function recordIntegrationToolAutoEvaluation(
  approvalId: string,
  autoEvaluation: IntegrationToolAutoEvaluation,
): Promise<void> {
  await db
    .update(integrationToolApprovalRequests)
    .set({ autoEvaluation })
    .where(eq(integrationToolApprovalRequests.id, approvalId));
}

export async function expireIntegrationToolApproval(
  approvalId: string,
): Promise<void> {
  await db
    .update(integrationToolApprovalRequests)
    .set({ status: 'expired' })
    .where(
      and(
        eq(integrationToolApprovalRequests.id, approvalId),
        eq(integrationToolApprovalRequests.status, 'pending'),
      ),
    );
}

async function upsertSessionOverride(
  tx: DatabaseOrTransaction,
  input: {
    sessionId: string;
    integrationId: string;
    toolName: string;
    mode: IntegrationToolSessionOverrideMode;
    setByUserId: string;
  },
): Promise<void> {
  await tx
    .insert(integrationToolSessionOverrides)
    .values(
      getIntegrationMcpToolAliases(input.integrationId, input.toolName).map(
        (toolName) => ({
          ...input,
          toolName,
          updatedAt: sql`clock_timestamp()`,
        }),
      ),
    )
    .onConflictDoUpdate({
      target: [
        integrationToolSessionOverrides.sessionId,
        integrationToolSessionOverrides.integrationId,
        integrationToolSessionOverrides.toolName,
      ],
      set: {
        mode: input.mode,
        setByUserId: input.setByUserId,
        updatedAt: sql`clock_timestamp()`,
      },
    });
}

export async function listIntegrationToolSessionOverrides(
  sessionId: string,
): Promise<IntegrationToolSessionOverrideMetadata[]> {
  const rows = await db
    .select()
    .from(integrationToolSessionOverrides)
    .where(eq(integrationToolSessionOverrides.sessionId, sessionId))
    .orderBy(
      integrationToolSessionOverrides.integrationId,
      integrationToolSessionOverrides.toolName,
    );
  return expandRenamedIntegrationToolPolicies(
    rows.map((row) => ({
      integrationId: row.integrationId,
      toolName: row.toolName,
      mode: row.mode,
    })),
  );
}

export async function suspendIntegrationToolAutoForSession(
  sessionId: string,
): Promise<boolean> {
  const rows = await db
    .update(sessions)
    .set({ autoToolApprovalsSuspendedAt: new Date() })
    .where(
      and(
        eq(sessions.id, sessionId),
        isNull(sessions.autoToolApprovalsSuspendedAt),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length > 0;
}

export async function setIntegrationToolAutoForSession(input: {
  sessionId: string;
  userId: string;
  enabled: boolean;
}): Promise<boolean> {
  const rows = await db
    .update(sessions)
    .set({
      autoToolApprovalsEnabled: input.enabled,
      ...(input.enabled ? { autoToolApprovalsSuspendedAt: null } : {}),
    })
    .where(
      and(
        eq(sessions.id, input.sessionId),
        eq(sessions.ownerUserId, input.userId),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length > 0;
}

export async function getIntegrationToolAutoForSession(input: {
  sessionId: string;
  userId: string;
}): Promise<{ enabled: boolean; suspended: boolean } | null> {
  const [row] = await db
    .select({
      enabled: sessions.autoToolApprovalsEnabled,
      suspendedAt: sessions.autoToolApprovalsSuspendedAt,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, input.sessionId),
        eq(sessions.ownerUserId, input.userId),
      ),
    )
    .limit(1);
  return row
    ? { enabled: row.enabled, suspended: row.suspendedAt != null }
    : null;
}

export async function isIntegrationToolAutoEnabledForSession(
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ enabled: sessions.autoToolApprovalsEnabled })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row?.enabled === true;
}

export async function isIntegrationToolAutoSuspendedForSession(
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ suspendedAt: sessions.autoToolApprovalsSuspendedAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row?.suspendedAt != null;
}

export async function insertAutoApprovedIntegrationToolApproval(
  context: { sessionId: string; userId: string },
  input: {
    integrationId: string;
    toolName: string;
    nativeRequestId: string;
    argsFingerprint: string;
    argsSummary: unknown;
    taskId?: string;
    autoEvaluation?: IntegrationToolAutoEvaluation;
    decidedBy?: 'requester' | 'model';
  },
): Promise<IntegrationToolApprovalMetadata> {
  return db.transaction(async (tx) => {
    const owner = await requireSessionOwner(tx, context);
    const [row] = await tx
      .insert(integrationToolApprovalRequests)
      .values({
        sessionId: context.sessionId,
        requesterUserId: owner.id,
        taskId: input.taskId ?? null,
        autoEvaluation: input.autoEvaluation ?? null,
        integrationId: input.integrationId,
        toolName: input.toolName,
        nativeRequestId: input.nativeRequestId,
        argsFingerprint: input.argsFingerprint,
        argsSummary: redactIntegrationToolArgs(input.argsSummary ?? {}),
        status: 'approved',
        decidedByUserId: input.decidedBy === 'model' ? null : owner.id,
        decidedAt: sql`clock_timestamp()`,
        expiresAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!row) throw new IntegrationToolApprovalUnavailableError('write_failed');
    return approvalMetadata(row);
  });
}

export async function insertAutoRejectedIntegrationToolApproval(
  context: { sessionId: string; userId: string },
  input: {
    integrationId: string;
    toolName: string;
    nativeRequestId: string;
    argsFingerprint: string;
    argsSummary: unknown;
    taskId?: string;
    autoEvaluation: IntegrationToolAutoEvaluation;
  },
): Promise<IntegrationToolApprovalMetadata> {
  return db.transaction(async (tx) => {
    const owner = await requireSessionOwner(tx, context);
    const [row] = await tx
      .insert(integrationToolApprovalRequests)
      .values({
        sessionId: context.sessionId,
        requesterUserId: owner.id,
        taskId: input.taskId ?? null,
        autoEvaluation: input.autoEvaluation,
        integrationId: input.integrationId,
        toolName: input.toolName,
        nativeRequestId: input.nativeRequestId,
        argsFingerprint: input.argsFingerprint,
        argsSummary: redactIntegrationToolArgs(input.argsSummary ?? {}),
        status: 'auto_rejected',
        decidedByUserId: null,
        decidedAt: sql`clock_timestamp()`,
        expiresAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!row) throw new IntegrationToolApprovalUnavailableError('write_failed');
    return approvalMetadata(row);
  });
}

export async function claimAutoApprovedIntegrationToolApproval(input: {
  approvalId: string;
  requesterUserId: string;
  unlessToolRejected?: {
    sessionId: string;
    integrationId: string;
    toolName: string;
  };
}): Promise<boolean> {
  const rejection = alias(integrationToolApprovalRequests, 'rejection');
  const tool = input.unlessToolRejected;
  const claimed = await claimApprovedIntegrationToolApproval(
    input,
    'auto_approved',
    tool
      ? {
          lock: (tx) => lockToolRejections(tx, tool),
          condition: notExists(
            db
              .select({ id: rejection.id })
              .from(rejection)
              .where(
                and(
                  eq(rejection.sessionId, tool.sessionId),
                  eq(rejection.requesterUserId, input.requesterUserId),
                  eq(rejection.decidedByUserId, input.requesterUserId),
                  isNull(rejection.taskId),
                  eq(rejection.integrationId, tool.integrationId),
                  inArray(rejection.toolName, [
                    ...getIntegrationMcpToolAliases(
                      tool.integrationId,
                      tool.toolName,
                    ),
                  ]),
                  eq(rejection.status, 'rejected'),
                ),
              ),
          ),
        }
      : undefined,
  );
  if (!claimed && tool) {
    await db
      .update(integrationToolApprovalRequests)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(integrationToolApprovalRequests.id, input.approvalId),
          eq(integrationToolApprovalRequests.status, 'approved'),
        ),
      );
  }
  return claimed;
}

export async function claimTaskIntegrationToolCall(input: {
  taskId: string;
  argsFingerprint: string;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [approved] = await tx
      .select({
        id: integrationToolApprovalRequests.id,
        decidedByUserId: integrationToolApprovalRequests.decidedByUserId,
      })
      .from(integrationToolApprovalRequests)
      .where(
        and(
          eq(integrationToolApprovalRequests.taskId, input.taskId),
          eq(
            integrationToolApprovalRequests.argsFingerprint,
            input.argsFingerprint,
          ),
          eq(integrationToolApprovalRequests.status, 'approved'),
          gt(
            integrationToolApprovalRequests.decidedAt,
            sql`clock_timestamp() - ${INTEGRATION_TOOL_APPROVAL_WINDOW_MINUTES} * interval '1 minute'`,
          ),
        ),
      )
      .orderBy(integrationToolApprovalRequests.createdAt)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!approved) return false;
    await tx
      .update(integrationToolApprovalRequests)
      .set({ status: approved.decidedByUserId ? 'consumed' : 'auto_approved' })
      .where(eq(integrationToolApprovalRequests.id, approved.id));
    return true;
  });
}

export async function recordIntegrationToolShadowEvaluation(input: {
  userId: string | null;
  taskId: string | null;
  integrationId: string;
  toolName: string;
  argsSummary: unknown;
  evaluation: IntegrationToolAutoEvaluation;
}): Promise<void> {
  await db.insert(integrationToolAutoEvaluations).values({
    userId: input.userId,
    taskId: input.taskId,
    integrationId: input.integrationId,
    toolName: input.toolName,
    argsSummary: redactIntegrationToolArgs(input.argsSummary ?? {}),
    evaluation: input.evaluation,
  });
}

export {
  approvalMetadata as integrationToolApprovalMetadata,
  policyMetadata as integrationToolPolicyMetadata,
};
export type { IntegrationToolApprovalRow, IntegrationToolPolicyRow };
