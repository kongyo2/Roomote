import type { JudgmentDecisionId } from './judgment-decision-catalog';

const JUDGMENT_DECISION_POLICY: Record<string, { roomoteModel: boolean }> = {
  'fast-agent-post-turn-memory': { roomoteModel: true },
  'task-run-memory-distillation': { roomoteModel: true },
  'unmentioned-thread-reply': { roomoteModel: true },
  'fast-agent-task-communication-triage': { roomoteModel: true },
  'fast-agent-launch-model': { roomoteModel: true },
  'channel-launch-gate': { roomoteModel: true },
  'requested-work-kind': { roomoteModel: true },
  'agentmail-auto-reply': { roomoteModel: true },
  'integration-tool-auto-evaluation': { roomoteModel: false },
  'session-status-judgment': { roomoteModel: true },
  'custom-automation-launch-gate': { roomoteModel: true },
};

export type { JudgmentDecisionId } from './judgment-decision-catalog';

export function getDecisionModelRequirements(decision?: JudgmentDecisionId): {
  excludeRoomoteModel: boolean;
} {
  return {
    excludeRoomoteModel:
      JUDGMENT_DECISION_POLICY[decision ?? '']?.roomoteModel !== true,
  };
}
