import { BRAIN_COLLECTOR_IDS } from '@roomote/types';

import {
  backfillBrainLinearIssuesStep,
  collectBrainLinearIssues,
  isBrainSourceAvailable,
} from '@roomote/sdk/server';

import type { BrainCollector } from './contracts';

export const linearIssuesCollector: BrainCollector = {
  id: BRAIN_COLLECTOR_IDS.linearIssues,
  displayName: 'Linear issues',
  async isEnabled() {
    return isBrainSourceAvailable('linear');
  },
  async collect({ now, limit }) {
    return collectBrainLinearIssues({ now, limit });
  },
  async backfill({ cursor, limit }) {
    return backfillBrainLinearIssuesStep({ cursor, limit });
  },
};
