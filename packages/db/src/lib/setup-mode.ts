import { eq, sql } from 'drizzle-orm';

import {
  normalizeSetupModeChoice,
  normalizeSetupNewSetupSession,
  type SetupModeChoice,
} from '@roomote/types';

import { type DatabaseOrTransaction, db } from '../db';
import { deploymentSettings, sessions } from '../schema';

const DEFAULT_DEPLOYMENT_ID = 'default';
const METADATA_KEY = 'setup_mode';

function readSetupModeChoice(metadata: unknown): SetupModeChoice | null {
  return normalizeSetupModeChoice(
    (metadata as Record<string, unknown> | null | undefined)?.[METADATA_KEY],
  );
}

/** The stored first-run setup choice, or null when none was made. */
export async function getSetupModeChoice(
  database: DatabaseOrTransaction = db,
): Promise<SetupModeChoice | null> {
  const deployment = await database.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: { metadata: true },
  });
  return readSetupModeChoice(deployment?.metadata);
}

/**
 * Store the setup choice by merging its own metadata key in SQL, so concurrent
 * writers of other settings cannot erase it and it cannot erase theirs.
 */
export async function setSetupModeChoice(
  choice: SetupModeChoice,
  database: DatabaseOrTransaction = db,
): Promise<void> {
  await database
    .insert(deploymentSettings)
    .values({
      id: DEFAULT_DEPLOYMENT_ID,
      metadata: { [METADATA_KEY]: choice },
      setupCompletedAt: null,
    })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: {
        metadata: sql`${deploymentSettings.metadata} || ${JSON.stringify({ [METADATA_KEY]: choice })}::jsonb`,
        updatedAt: new Date(),
      },
    });
}

/**
 * When the administrator left guided setup, if this is the setup conversation:
 * setup turns Roomote would start there are closed from that time on. Null
 * means they may run, which is always the case for other conversations.
 *
 * The session named by the choice counts as well as the current link in
 * `setup_new_state`, because a concurrent whole-state write can drop the link.
 */
export async function getSetupTurnsClosedAt(
  fastConversationId: string,
  database: DatabaseOrTransaction = db,
): Promise<string | null> {
  const deployment = await database.query.deploymentSettings.findFirst({
    where: eq(deploymentSettings.id, DEFAULT_DEPLOYMENT_ID),
    columns: { metadata: true, setupNewState: true },
  });
  const choice = readSetupModeChoice(deployment?.metadata);
  if (choice?.mode !== 'manual' && choice?.mode !== 'finished') return null;

  const linkedSessionId = normalizeSetupNewSetupSession(
    deployment?.setupNewState?.setupSession,
  )?.sessionId;
  if (!choice.setupSessionId && !linkedSessionId) return null;

  const session = await database.query.sessions.findFirst({
    where: eq(sessions.fastConversationId, fastConversationId),
    columns: { id: true },
  });
  return session &&
    (session.id === choice.setupSessionId || session.id === linkedSessionId)
    ? choice.chosenAt
    : null;
}
