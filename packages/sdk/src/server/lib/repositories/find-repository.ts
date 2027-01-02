import type {
  AuthTokenContext,
  RunTokenContext,
  SourceControlProvider,
} from '@roomote/types';
import { db, repositories, eq, and } from '@roomote/db/server';

export const findRepository = (
  auth: AuthTokenContext | RunTokenContext,
  fullName: string,
  input?: { sourceControlProvider?: SourceControlProvider },
) => {
  return db.query.repositories.findFirst({
    where: and(
      eq(repositories.isActive, true),
      eq(repositories.fullName, fullName),
      ...(input?.sourceControlProvider
        ? [eq(repositories.sourceControlProvider, input.sourceControlProvider)]
        : []),
    ),
  });
};
