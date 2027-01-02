import { useMutation } from '@tanstack/react-query';

import { useTRPCClient } from '@/trpc/client';

export const useAuthenticateLinearAccount = () => {
  const trpcClient = useTRPCClient();

  return useMutation({
    mutationFn: async (redirectPath: string) => {
      const path = await trpcClient.mcpConnections.connect.mutate({
        mcpId: 'linear',
        role: 'linear_user_link',
        redirectTo: redirectPath,
      });

      window.location.href = new URL(path, window.location.origin).toString();

      return new Promise<void>(() => {});
    },
  });
};
