import { TRPCError } from '@trpc/server';

import {
  getIntegrationToolAutoForSession,
  isDeploymentExperimentEnabled,
  setIntegrationToolAutoForSession,
} from '@roomote/db/server';
import { AUTO_DECISION_REQUIREMENTS } from '@roomote/cloud-agents/server/integration-tool-auto-evaluation';
import { resolveDecisionModel } from '@roomote/cloud-agents/server/typesafe-judgment';

import type { UserAuthSuccess } from '@/types';

type FastSessionAutoToolApprovals = {
  available: boolean;
  enabled: boolean;
  suspended: boolean;
};

export async function isAutoToolApprovalsExperimentEnabled(
  auth: UserAuthSuccess,
): Promise<boolean> {
  return (
    auth.nightlyExperimentsEnabled === true &&
    (await isDeploymentExperimentEnabled('integrationToolAutoApprovals'))
  );
}

export async function canAssessAutoToolApprovals(): Promise<boolean> {
  const model = await resolveDecisionModel(AUTO_DECISION_REQUIREMENTS).catch(
    () => null,
  );
  return model?.kind === 'judgment';
}

export async function getFastSessionAutoToolApprovalsCommand(
  auth: UserAuthSuccess,
  input: { sessionId?: string },
): Promise<FastSessionAutoToolApprovals> {
  if (!(await isAutoToolApprovalsExperimentEnabled(auth))) {
    return { available: false, enabled: false, suspended: false };
  }
  const [available, state] = await Promise.all([
    canAssessAutoToolApprovals(),
    input.sessionId
      ? getIntegrationToolAutoForSession({
          sessionId: input.sessionId,
          userId: auth.userId,
        })
      : Promise.resolve({ enabled: false, suspended: false }),
  ]);
  if (!state) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Session not found' });
  }
  return { available, ...state };
}

export async function setFastSessionAutoToolApprovalsCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string; enabled: boolean },
): Promise<FastSessionAutoToolApprovals> {
  if (!(await isAutoToolApprovalsExperimentEnabled(auth))) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Auto tool approvals are not enabled.',
    });
  }
  if (input.enabled && !(await canAssessAutoToolApprovals())) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Auto isn’t available yet.',
    });
  }
  const changed = await setIntegrationToolAutoForSession({
    sessionId: input.sessionId,
    userId: auth.userId,
    enabled: input.enabled,
  });
  if (!changed) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Session not found' });
  }
  return getFastSessionAutoToolApprovalsCommand(auth, {
    sessionId: input.sessionId,
  });
}
