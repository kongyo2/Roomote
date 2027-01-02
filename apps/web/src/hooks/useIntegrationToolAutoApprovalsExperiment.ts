'use client';

import { useDeploymentExperimentRuntime } from './useDeploymentExperiments';

export function useIntegrationToolAutoApprovalsExperiment() {
  return useDeploymentExperimentRuntime('integrationToolAutoApprovals');
}
