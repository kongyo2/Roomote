import type { EnvironmentConfig } from '@roomote/types';

export interface RepositoryWorkspace {
  type: 'repository';
  repository: string;
  branch?: string;
  allowMissingBranchFallback?: boolean;
  sha?: string;
}

export interface NoRepositoriesWorkspace {
  type: 'no_repositories';
}

export interface RepositorySetWorkspace {
  type: 'repository_set';
  repositories: string[];
}

export interface AllRepositoriesWorkspace {
  type: 'all_repositories';
}

export interface EnvironmentWorkspace {
  type: 'environment';
  environmentId: string;
  environmentConfig: EnvironmentConfig;
  sourceRepo?: string;
  sourceBranch?: string;
  allowMissingBranchFallback?: boolean;
  sourceSha?: string;
}

export type WorkspaceConfig =
  | NoRepositoriesWorkspace
  | RepositoryWorkspace
  | RepositorySetWorkspace
  | AllRepositoriesWorkspace
  | EnvironmentWorkspace;
