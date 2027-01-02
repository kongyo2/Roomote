import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

import { describeError, retryOnConnectionError } from './migration-retry';

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const migrationsFolder =
  process.env.DRIZZLE_MIGRATIONS_FOLDER ??
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'drizzle');

let rejectCurrentAttempt: ((error: unknown) => void) | null = null;

process.on('uncaughtException', (error) => {
  if (rejectCurrentAttempt) {
    rejectCurrentAttempt(error);
    return;
  }

  console.error(
    `Database migration failed unexpectedly: ${describeError(error)}`,
  );
  console.error(error);
  process.exit(1);
});

async function runMigrationsOnce(): Promise<void> {
  const client = postgres(databaseUrl!, { max: 1 });

  const uncaught = new Promise<never>((_, reject) => {
    rejectCurrentAttempt = reject;
  });

  try {
    await Promise.race([
      migrate(drizzle(client), { migrationsFolder }),
      uncaught,
    ]);
  } finally {
    rejectCurrentAttempt = null;
    await client.end({ timeout: 5 }).catch(() => undefined);
  }
}

try {
  await retryOnConnectionError(runMigrationsOnce, {
    maxAttempts: MAX_ATTEMPTS,
    delayMs: RETRY_DELAY_MS,
    onRetry: (error, attempt, maxAttempts) => {
      console.warn(
        `Database migration attempt ${attempt}/${maxAttempts} lost its connection (${describeError(error)}); retrying.`,
      );
    },
  });
  console.log('Database migrations applied.');
} catch (error) {
  console.error(`Database migration failed: ${describeError(error)}`);
  console.error(error);
  process.exit(1);
}
