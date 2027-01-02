import { createFastAgentConversationArtifact } from './create-session-artifact';

type FastAgentArtifactInput = Omit<
  Parameters<typeof createFastAgentConversationArtifact>[0],
  'fastConversationId'
>;

export function buildFastAgentArtifactCreator(fastConversationId: string) {
  return (artifact: FastAgentArtifactInput) =>
    createFastAgentConversationArtifact({ fastConversationId, ...artifact });
}
