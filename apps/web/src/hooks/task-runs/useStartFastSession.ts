import { useMutation } from '@tanstack/react-query';

import type {
  ComputeProvider,
  LaunchCodingHarness,
  ReasoningEffort,
} from '@roomote/types';
import { useTRPCClient } from '@/trpc/client';

export function useStartFastSession(options?: {
  onSuccess?: (
    result: StartFastSessionResult,
    variables: StartFastSessionVariables,
  ) => void;
  onError?: (error: Error) => void;
}) {
  const trpcClient = useTRPCClient();

  return useMutation({
    mutationFn: (variables: StartFastSessionVariables) =>
      trpcClient.fastSessions.start.mutate(variables),
    ...options,
  });
}

type StartFastSessionResult = {
  sessionId: string;
  fastConversationId?: string;
  taskId?: string;
};

type StartFastSessionVariables = {
  text: string;
  images?: string[];
  attachmentTexts?: string[];
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  conversationId?: string;
  autoToolApprovals?: boolean;
  pinnedLaunch?: {
    launchId: string;
    repo: string;
    branch?: string;
    sha?: string;
    environmentId?: string;
    harness?: LaunchCodingHarness;
    computeProvider?: ComputeProvider;
  };
};
