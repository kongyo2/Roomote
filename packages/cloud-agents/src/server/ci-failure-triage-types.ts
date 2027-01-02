import type { SourceControlProvider } from '@roomote/types';

export type FailedCiRun = {
  provider: SourceControlProvider;
  repositoryId: string;
  repositoryFullName: string;
  repositoryHost?: string | null;
  externalRepoId?: string | null;
  defaultBranch: string;
  headBranch: string;
  headSha: string;
  workflowOrPipelineName: string;
  runId: string;
  runUrl: string;
  failureEvidence?: string | null;
  completedAt?: Date | null;
};
