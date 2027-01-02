import type { ManagedDeploymentAccess } from '@roomote/types';

export type UserResource = {
  username: string | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  primaryEmailAddress: { id: string; emailAddress: string } | null;
  emailAddresses: { id: string; emailAddress: string }[];
  imageUrl: string;
  createdAt: Date | number | null;
};

export type AuthorizedUser = {
  userId: string;
  name: string | null;
  primaryEmail: string | null;
  isAdmin: boolean;
  anonymousAnalyticsEnabled: boolean;
  cloudEnabled: boolean;
  brainConfigured?: boolean;
  nightlyExperimentsEnabled?: boolean;
  cookieConsentedAt: number | null;
  managedAccess?: ManagedDeploymentAccess;
  resource: UserResource;
};

export type AuthError = {
  success: false;
  error: string;
};

export type UserAuthSuccess = {
  success: true;
  userType: 'user';
} & AuthorizedUser;

export type RunAuthTokenSuccess = {
  success: true;
  userType: 'run';
  runId: number;
  userId: string | null;
  name: string | null;
  primaryEmail: string | null;
  isAdmin: boolean;
};

export type UserAuthTokenSuccess = {
  success: true;
  userType: 'user';
  userId: string;
  name: string | null;
  primaryEmail: string | null;
  isAdmin: boolean;
};
