export { PACKAGED_AUTOMATION_SKILL_INVOCATIONS } from '../../packaged-skill-invocations';

import { PACKAGED_WORKFLOW_PHASE_SKILL_INVOCATIONS } from '../../packaged-skill-invocations';

const PACKAGED_SKILL_INVOCATION_SET = new Set<string>(
  PACKAGED_WORKFLOW_PHASE_SKILL_INVOCATIONS,
);

export function isRecognizedInitialSkillInvocation({
  skillName,
}: {
  skillName: string;
}) {
  return PACKAGED_SKILL_INVOCATION_SET.has(skillName);
}
