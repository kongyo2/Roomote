import type {
  AuthTokenContext,
  RunTokenContext,
  SourceControlProvider,
} from '@roomote/types';
import { db, repositories, eq, and } from '@roomote/db/server';

export const listRepositories = (
  auth: AuthTokenContext | RunTokenContext,
  input?: { sourceControlProvider?: SourceControlProvider },
) => {
  return db.query.repositories.findMany({
    where: input?.sourceControlProvider
      ? and(
          eq(repositories.isActive, true),
          eq(repositories.sourceControlProvider, input.sourceControlProvider),
        )
      : eq(repositories.isActive, true),
  });
};
