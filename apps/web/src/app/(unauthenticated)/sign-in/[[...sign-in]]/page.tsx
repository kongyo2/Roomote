import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getDeploymentAccountLinkHelpText } from '@roomote/db/server';

import {
  canVisitorSignUp,
  getRequestInviteSummary,
} from '@/lib/server/access-policy';
import { getSignedInAuthContext } from '@/lib/server/auth-context';
import { resolveAuthProviderConfig } from '@/lib/server/auth-provider-config';
import { isSelfServicePasswordResetAvailable } from '@/lib/server/self-service-password-reset';
import { getSafeSignInRedirectPath } from '@/lib/auth-redirect';
import { PAGE_METADATA } from '@/lib/metadata';

import { type AuthProvider } from '../../auth-form';
import { SignInPageClient } from './page.client';

async function getConfiguredAuthProviders(): Promise<AuthProvider[]> {
  const config = await resolveAuthProviderConfig();
  return config.enabledProviders;
}

function hasInvitedParam(invited: string | string[] | undefined): boolean {
  if (Array.isArray(invited)) {
    return invited.some((value) => value.length > 0);
  }
  return typeof invited === 'string' && invited.length > 0;
}

export async function generateMetadata(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const searchParams = await props.searchParams;
  return hasInvitedParam(searchParams.invited)
    ? PAGE_METADATA.invite
    : PAGE_METADATA.logIn;
}

export default async function Page(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const enabledProviders = await getConfiguredAuthProviders();
  const [
    canSignUp,
    invite,
    searchParams,
    authContext,
    accountLinkHelpText,
    passwordResetAvailable,
  ] = await Promise.all([
    canVisitorSignUp(),
    getRequestInviteSummary(),
    props.searchParams,
    getSignedInAuthContext(),
    getDeploymentAccountLinkHelpText(),
    isSelfServicePasswordResetAvailable(),
  ]);

  if (authContext.success) {
    redirect(getSafeSignInRedirectPath(searchParams.redirect_url, '/'));
  }

  return (
    <SignInPageClient
      enabledProviders={enabledProviders}
      canSignUp={canSignUp}
      inviteRole={invite?.role ?? null}
      inviteInvalid={hasInvitedParam(searchParams.invited) && invite === null}
      accountLinkHelpText={accountLinkHelpText}
      passwordResetAvailable={passwordResetAvailable}
    />
  );
}
