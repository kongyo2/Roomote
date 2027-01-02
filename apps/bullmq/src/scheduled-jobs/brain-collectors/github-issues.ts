import { BRAIN_COLLECTOR_IDS } from '@roomote/types';

import {
  backfillBrainGithubIssuesStep,
  collectBrainGithubIssues,
  isBrainSourceAvailable,
} from '@roomote/sdk/server';

import type { BrainCollector } from './contracts';

export const githubIssuesCollector: BrainCollector = {
  id: BRAIN_COLLECTOR_IDS.githubIssues,
  displayName: 'GitHub issues',
  async isEnabled() {
    return isBrainSourceAvailable('github');
  },
  async collect({ now, limit }) {
    return collectBrainGithubIssues({ now, limit });
  },
  async backfill({ cursor }) {
    return backfillBrainGithubIssuesStep({ cursor });
  },
};
