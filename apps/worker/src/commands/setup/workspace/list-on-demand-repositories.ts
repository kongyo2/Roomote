import { sdk } from '@roomote/sdk/client';
import {
  DEFAULT_SOURCE_CONTROL_PROVIDER,
  type SourceControlProvider,
} from '@roomote/types';

import type { OnDemandRepository } from '../../../workspace/on-demand-repositories';

type ListedRepository = Awaited<
  ReturnType<typeof sdk.repositories.listRepositories>
>[number];

function toOnDemandRepository(
  repository: Pick<ListedRepository, 'fullName'> &
    Partial<
      Pick<
        ListedRepository,
        'sourceControlProvider' | 'defaultBranch' | 'description' | 'private'
      >
    >,
  sourceControlProvider: SourceControlProvider,
): OnDemandRepository {
  return {
    fullName: repository.fullName,
    sourceControlProvider,
    defaultBranch: repository.defaultBranch || 'main',
    description: repository.description ?? null,
    private: repository.private ?? false,
  };
}

export async function listOnDemandRepositories(
  {
    sourceControlProvider = DEFAULT_SOURCE_CONTROL_PROVIDER,
    repositoryProviders,
  }: {
    sourceControlProvider?: SourceControlProvider;
    repositoryProviders?: Record<string, SourceControlProvider>;
  },
  { checkoutableOnly = false }: { checkoutableOnly?: boolean } = {},
): Promise<OnDemandRepository[]> {
  const stampedProviders = Object.entries(repositoryProviders ?? {});

  if (stampedProviders.length === 0) {
    const repositories = await sdk.repositories.listRepositories({
      sourceControlProvider,
    });

    return repositories.map((repository) =>
      toOnDemandRepository(
        repository,
        repository.sourceControlProvider ?? sourceControlProvider,
      ),
    );
  }

  const active = await sdk.repositories.listRepositories({});

  if (checkoutableOnly) {
    return stampedProviders.flatMap(([fullName, provider]) => {
      const repository = active.find(
        (candidate) =>
          candidate.fullName === fullName &&
          (candidate.sourceControlProvider ??
            DEFAULT_SOURCE_CONTROL_PROVIDER) === provider,
      );

      return repository ? [toOnDemandRepository(repository, provider)] : [];
    });
  }

  const listed = new Map(
    active.map((repository) => [repository.fullName, repository]),
  );

  return stampedProviders.map(([fullName, provider]) =>
    toOnDemandRepository(listed.get(fullName) ?? { fullName }, provider),
  );
}
