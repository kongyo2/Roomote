import {
  canManageCustomMcpServer,
  type CustomMcpAuthTarget,
} from '@roomote/sdk/server';

export function canAuthorizeCustomMcpConnection(input: {
  target: Pick<CustomMcpAuthTarget, 'ownerUserId' | 'createdByUserId'>;
  connectionUserId: string | null;
  userId: string;
  isAdmin: boolean;
}): boolean {
  if (input.connectionUserId !== input.target.ownerUserId) return false;
  return canManageCustomMcpServer(input.target, {
    userId: input.userId,
    isAdmin: input.isAdmin,
  });
}
