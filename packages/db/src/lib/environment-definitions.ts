import type { EnvironmentConfig } from '@roomote/types';
import { eq, sql } from 'drizzle-orm';

import { db, type DatabaseOrTransaction } from '../db';
import { environmentRepositoryMappings, environments } from '../schema';
import {
  createEnvironmentConfigVersionSnapshot,
  type CreateEnvironmentConfigVersionInput,
} from './environment-config-versions';
import { softDeleteEnvironmentSnapshots } from './environment-snapshots';
import { runInTransactionIfAvailable } from './transaction-utils';

type EnvironmentDefinitionFields = {
  name?: string;
  description?: string | null;
  config?: EnvironmentConfig;
};

type UpdateEnvironmentDefinitionInput = {
  environmentId: string;
  fields: EnvironmentDefinitionFields;
  updatedAt?: Date;
  repositoryIds?: string[];
  configVersion?: Omit<CreateEnvironmentConfigVersionInput, 'environmentId'>;
  preserveVerification?: boolean;
  registerVerificationTaskId?: string;
};

type UpdateEnvironmentDefinitionResult = {
  updated: boolean;
  snapshotsInvalidated: boolean;
  verificationCleared: boolean;
};

const VERIFICATION_RESET_FIELDS = {
  isVerified: false,
  verifiedAt: null,
  verificationError: null,
  verificationTaskId: null,
} as const;

function hasOwnKey<T extends object, K extends PropertyKey>(
  value: T,
  key: K,
): value is T & Record<K, unknown> {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableJsonValue);
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
        .map(([key, entryValue]) => [key, stableJsonValue(entryValue)]),
    );
  }

  return value;
}

function configsMatch(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(stableJsonValue(left)) ===
    JSON.stringify(stableJsonValue(right))
  );
}

function runtimeConfig(
  config: EnvironmentConfig,
): Omit<EnvironmentConfig, 'name' | 'description'> {
  const { name: _name, description: _description, ...runtimeFields } = config;
  return runtimeFields;
}

function stringSetsMatch(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();

  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

export async function updateEnvironmentDefinition(
  dbOrTx: DatabaseOrTransaction,
  input: UpdateEnvironmentDefinitionInput,
): Promise<UpdateEnvironmentDefinitionResult> {
  return runInTransactionIfAvailable(dbOrTx, (tx) =>
    updateEnvironmentDefinitionLocked(tx, input),
  );
}

async function updateEnvironmentDefinitionLocked(
  dbOrTx: DatabaseOrTransaction,
  input: UpdateEnvironmentDefinitionInput,
): Promise<UpdateEnvironmentDefinitionResult> {
  const now = input.updatedAt ?? new Date();

  const [currentEnvironment] = await dbOrTx
    .select({
      name: environments.name,
      description: environments.description,
      config: environments.config,
    })
    .from(environments)
    .where(eq(environments.id, input.environmentId))
    .for('update');

  if (!currentEnvironment) {
    return {
      updated: false,
      snapshotsInvalidated: false,
      verificationCleared: false,
    };
  }

  const changedFields: EnvironmentDefinitionFields = {};
  let runtimeConfigChanged = false;

  if (
    hasOwnKey(input.fields, 'name') &&
    input.fields.name !== undefined &&
    input.fields.name !== currentEnvironment.name
  ) {
    changedFields.name = input.fields.name;
  }

  if (
    hasOwnKey(input.fields, 'description') &&
    input.fields.description !== undefined &&
    (input.fields.description ?? null) !==
      (currentEnvironment.description ?? null)
  ) {
    changedFields.description = input.fields.description;
  }

  if (
    hasOwnKey(input.fields, 'config') &&
    input.fields.config !== undefined &&
    !configsMatch(input.fields.config, currentEnvironment.config)
  ) {
    changedFields.config = input.fields.config;
    runtimeConfigChanged = !configsMatch(
      runtimeConfig(input.fields.config),
      runtimeConfig(currentEnvironment.config),
    );
  }

  let repositoryIdsChanged = false;

  if (input.repositoryIds !== undefined) {
    const currentMappings = await dbOrTx
      .select({ repositoryId: environmentRepositoryMappings.repositoryId })
      .from(environmentRepositoryMappings)
      .where(
        eq(environmentRepositoryMappings.environmentId, input.environmentId),
      );

    repositoryIdsChanged = !stringSetsMatch(
      input.repositoryIds,
      currentMappings.map((mapping) => mapping.repositoryId),
    );
  }

  const hasEnvironmentFieldChanges =
    Object.keys(changedFields).length > 0 || repositoryIdsChanged;

  if (!hasEnvironmentFieldChanges) {
    return {
      updated: false,
      snapshotsInvalidated: false,
      verificationCleared: false,
    };
  }

  const isRuntimeAffectingEdit = runtimeConfigChanged || repositoryIdsChanged;
  const verificationCleared =
    isRuntimeAffectingEdit && !input.preserveVerification;

  await dbOrTx
    .update(environments)
    .set({
      ...changedFields,
      ...(verificationCleared
        ? {
            ...VERIFICATION_RESET_FIELDS,
            ...(input.registerVerificationTaskId
              ? { verificationTaskId: input.registerVerificationTaskId }
              : {}),
          }
        : {}),
      updatedAt: now,
    })
    .where(eq(environments.id, input.environmentId));

  if (isRuntimeAffectingEdit) {
    await softDeleteEnvironmentSnapshots(dbOrTx, {
      environmentId: input.environmentId,
      updatedAt: now,
    });
  }

  if (input.configVersion) {
    await createEnvironmentConfigVersionSnapshot(dbOrTx, {
      environmentId: input.environmentId,
      ...input.configVersion,
    });
  }

  if (input.repositoryIds !== undefined && repositoryIdsChanged) {
    await dbOrTx
      .delete(environmentRepositoryMappings)
      .where(
        eq(environmentRepositoryMappings.environmentId, input.environmentId),
      );

    const mappings = input.repositoryIds.map((repositoryId) => ({
      environmentId: input.environmentId,
      repositoryId,
    }));

    if (mappings.length > 0) {
      await dbOrTx.insert(environmentRepositoryMappings).values(mappings);
    }
  }

  return {
    updated: true,
    snapshotsInvalidated: isRuntimeAffectingEdit,
    verificationCleared,
  };
}

type RecordEnvironmentVerificationInput = {
  environmentId: string;
  verificationTaskId: string;
  success: boolean;
  error?: string | null;
  verifiedAt?: Date;
};

export async function recordEnvironmentVerification(
  dbOrTx: DatabaseOrTransaction,
  input: RecordEnvironmentVerificationInput,
): Promise<{ recorded: boolean }> {
  return runInTransactionIfAvailable(dbOrTx, async (tx) => {
    const [current] = await tx
      .select({ verificationTaskId: environments.verificationTaskId })
      .from(environments)
      .where(eq(environments.id, input.environmentId))
      .for('update');

    if (!current) {
      return { recorded: false };
    }

    if (current.verificationTaskId !== input.verificationTaskId) {
      return { recorded: false };
    }

    if (input.success) {
      await tx
        .update(environments)
        .set({
          isVerified: true,
          verifiedAt: input.verifiedAt ?? new Date(),
          verificationError: null,
        })
        .where(eq(environments.id, input.environmentId));
    } else {
      await tx
        .update(environments)
        .set({
          isVerified: false,
          verifiedAt: null,
          verificationError: input.error ?? null,
        })
        .where(eq(environments.id, input.environmentId));
    }

    return { recorded: true };
  });
}

export async function beginEnvironmentVerification(
  dbOrTx: DatabaseOrTransaction,
  input: { environmentId: string; verificationTaskId: string },
): Promise<void> {
  await dbOrTx
    .update(environments)
    .set({
      ...VERIFICATION_RESET_FIELDS,
      verificationTaskId: input.verificationTaskId,
    })
    .where(eq(environments.id, input.environmentId));
}

export async function withEnvironmentVerificationRetryLock<T>(
  environmentId: string,
  mutation: (tx: DatabaseOrTransaction) => Promise<T>,
): Promise<T> {
  return runInTransactionIfAvailable(db, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`environment-verification-retry:${environmentId}`}))`,
    );
    return mutation(tx);
  });
}
