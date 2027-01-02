import {
  emptyJobResult,
  type AutomationJobResult,
  type AutomationRunOpts,
} from './types';

export async function issueFixerJob(
  _opts: AutomationRunOpts,
): Promise<AutomationJobResult> {
  const result = emptyJobResult();
  result.skippedReason =
    'Triage Issues runs from source-control issue webhooks only (GitHub, GitLab, Gitea).';
  return result;
}
