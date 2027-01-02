import { PACKAGED_WORKFLOW_PHASE_SKILL_INVOCATIONS } from '@roomote/cloud-agents';

export const PLAN_WORKFLOW_SKILL = 'plan-repo-implementation';

const WORKFLOW_PHASE_SKILL_SET = new Set<string>(
  PACKAGED_WORKFLOW_PHASE_SKILL_INVOCATIONS,
);

interface WorkflowSkillTransition {
  nextSkill: string | null;
  queueContinuation: boolean;
}

export function resolveWorkflowSkillTransition({
  previousSkill,
  loadedSkill,
  inFlight,
}: {
  previousSkill: string | null;
  loadedSkill: string;
  inFlight: boolean;
}): WorkflowSkillTransition {
  if (!WORKFLOW_PHASE_SKILL_SET.has(loadedSkill)) {
    return { nextSkill: previousSkill, queueContinuation: false };
  }

  return {
    nextSkill: loadedSkill,
    queueContinuation:
      inFlight &&
      previousSkill === PLAN_WORKFLOW_SKILL &&
      loadedSkill !== PLAN_WORKFLOW_SKILL,
  };
}
