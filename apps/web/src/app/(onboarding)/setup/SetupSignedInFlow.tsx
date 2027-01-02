'use client';

import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import type { SetupModelProviderId } from '@roomote/types';

import { useUser } from '@/hooks/useUser';
import {
  DEFAULT_SETUP_REDIRECT_PATH,
  getSetupRedirectPath,
} from '@/lib/setup-status';
import { useTRPC } from '@/trpc/client';
import { Button } from '@/components/system';

import { StepWelcome } from './StepWelcome';
import { StepInferenceProvider } from './StepInferenceProvider';
import { StepConfigureInference } from './StepConfigureInference';
import { StepSetupMode } from './StepSetupMode';
import { ManualSetupChecklist } from './ManualSetupChecklist';
import { FinishSetupButton } from './FinishSetupButton';
import { useSetupFlow } from './hooks';
import { useStartGuidedSetup } from './useStartGuidedSetup';
import { withoutInferenceSetupParams } from './types';
import { LoadingSetupFlow, stepTransitionVariants } from './SetupBootstrapFlow';

/**
 * Signed-in first-run setup, up to the setup session.
 *
 * Once inference is usable, this page asks how to continue and starts nothing
 * by itself. In guided setup, repository access, starter work, sandbox
 * configuration, and recommended automations belong to the setup conversation.
 * In manual setup, this page is the checklist.
 */
export function SetupSignedInFlow() {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { authStatus, isSignedIn, user } = useUser();
  const isAdmin = user?.isAdmin === true;
  const [pendingModelProvider, setPendingModelProvider] =
    useState<SetupModelProviderId | null>(null);
  const trackWelcomeSeen = useMutation(
    trpc.setupNew.trackWelcomeSeen.mutationOptions(),
  );
  const startGuided = useStartGuidedSetup();
  const openingSession = startGuided.isPending || startGuided.isSuccess;
  const setupStatus = useQuery(
    trpc.setup.status.queryOptions(undefined, {
      enabled: isSignedIn && isAdmin,
      staleTime: 30_000,
    }),
  );
  // Always checked on arrival: a cached status may name a deleted session.
  const sessionStatus = useQuery(
    trpc.setup.sessionStatus.queryOptions(undefined, {
      enabled:
        isSignedIn && isAdmin && setupStatus.data?.setupCompletedAt == null,
      staleTime: 0,
      refetchOnMount: 'always',
    }),
  );
  // A failed refresh keeps the open step, and what is typed in it. A cached
  // session still has to be checked before it is opened.
  const sessionStatusFailed =
    sessionStatus.isError &&
    sessionStatus.data?.mode !== 'choice' &&
    sessionStatus.data?.mode !== 'manual';
  const mode = sessionStatusFailed ? undefined : sessionStatus.data?.mode;
  const {
    step,
    transitionDirection,
    entryContext,
    goToStep,
    goToPreviousStep,
    goToNextStep,
    canGoBack,
    readSetupSearchParams,
    commitSetupUrl,
    syncUrl,
    status,
    isLoading,
    isError: flowStatusIsError,
  } = useSetupFlow({
    enabled: isSignedIn && isAdmin,
    // setup.status drives the redirect Home below and is cached separately
    // from the flow status, so its completion signal gates URL sync too.
    // Wait for it to settle so a stale flow status cannot rewrite /setup
    // while that redirect is starting. The same goes for the setup session.
    syncUrl:
      !setupStatus.isLoading &&
      setupStatus.data?.setupCompletedAt == null &&
      mode === 'choice',
  });
  // A failed refresh keeps what is shown; the status is polled.
  const isError = flowStatusIsError && !status;

  const selectedModelProvider =
    pendingModelProvider ?? status?.setupNewState.modelProvider;

  useEffect(() => {
    // Leave the URL alone once setup is complete so this sync cannot
    // supersede the redirect Home below.
    if (!syncUrl) return;
    const params = readSetupSearchParams();
    if (selectedModelProvider) {
      if (params.get('modelProvider') === selectedModelProvider) return;
      params.set('modelProvider', selectedModelProvider);
    } else {
      if (!params.has('modelProvider')) return;
      params.delete('modelProvider');
    }
    commitSetupUrl(params);
  }, [commitSetupUrl, readSetupSearchParams, selectedModelProvider, syncUrl]);

  const shouldEvaluateSetupRedirect = isSignedIn && isAdmin;
  const setupRedirectPath =
    shouldEvaluateSetupRedirect &&
    !setupStatus.isError &&
    setupStatus.data != null
      ? getSetupRedirectPath(setupStatus.data)
      : null;
  // Setup is complete once the setup Session records it. This page only
  // bootstraps inference for a fresh deployment, so a completed deployment
  // (for example an admin reopening the Cloud "open your deployment" link)
  // has nothing left to show here.
  const setupAlreadyCompleted =
    shouldEvaluateSetupRedirect &&
    !setupStatus.isError &&
    setupStatus.data?.setupCompletedAt != null;

  useEffect(() => {
    if (authStatus === 'signed-in' && !isAdmin) {
      router.replace('/');
      return;
    }
    if (!shouldEvaluateSetupRedirect) return;
    if (!setupStatus.isLoading && !setupStatus.isError && setupStatus.data) {
      if (
        setupRedirectPath &&
        setupRedirectPath !== DEFAULT_SETUP_REDIRECT_PATH
      ) {
        router.replace(setupRedirectPath);
        return;
      }
      // Leave the hand-off to the setup Session alone when it is in flight;
      // otherwise a completed deployment goes Home.
      if (setupRedirectPath === null && !openingSession) {
        router.replace('/');
      }
    }
    if (isError) router.replace('/');
  }, [
    authStatus,
    isAdmin,
    isError,
    openingSession,
    router,
    setupRedirectPath,
    setupStatus.data,
    setupStatus.isError,
    setupStatus.isLoading,
    shouldEvaluateSetupRedirect,
  ]);

  useEffect(() => {
    if (status?.setupNewState.modelProvider) setPendingModelProvider(null);
  }, [status?.setupNewState.modelProvider]);

  // setup.status is cached for longer, so it may not know yet.
  const completedElsewhere = !setupAlreadyCompleted && mode === 'completed';
  useEffect(() => {
    if (!completedElsewhere) return;
    void queryClient.invalidateQueries({
      queryKey: trpc.setup.status.queryKey(),
    });
    router.replace('/');
  }, [completedElsewhere, queryClient, router, trpc]);

  const guidedSessionId =
    mode === 'guided' && !sessionStatus.isFetching && !openingSession
      ? sessionStatus.data?.sessionId
      : null;
  useEffect(() => {
    if (guidedSessionId) router.replace(`/sessions/${guidedSessionId}`);
  }, [guidedSessionId, router]);

  // The checklist does not depend on inference, so it stays available when the
  // provider is removed later.
  const inferenceStepsOver =
    !setupAlreadyCompleted &&
    (mode === 'manual' ||
      (mode === 'choice' && status?.modelSetup.setupSatisfied === true));
  // The inference steps are over, so their docs and results no longer apply.
  const searchParams = useSearchParams();
  const cleanedSearchParams = useMemo(
    () =>
      inferenceStepsOver
        ? withoutInferenceSetupParams(new URLSearchParams(searchParams))
        : null,
    [inferenceStepsOver, searchParams],
  );
  useEffect(() => {
    if (cleanedSearchParams) commitSetupUrl(cleanedSearchParams);
  }, [cleanedSearchParams, commitSetupUrl]);

  if (!isSignedIn || !isAdmin) return null;
  if (isError) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Unable to load setup. Redirecting you to Home.
        </p>
        <Button type="button" size="sm" onClick={() => router.replace('/')}>
          Go home
        </Button>
      </div>
    );
  }
  if (isLoading || !status) return <LoadingSetupFlow />;
  // Hold the spinner instead of flashing the inference prompts while the
  // completion check is in flight or the redirect Home is pending.
  if (
    shouldEvaluateSetupRedirect &&
    (setupStatus.isLoading || setupAlreadyCompleted)
  ) {
    return <LoadingSetupFlow />;
  }

  if (sessionStatusFailed) {
    return (
      <div className="mx-auto max-w-md space-y-4 text-center">
        <p className="font-semibold">Setup progress could not be loaded.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            loading={sessionStatus.isFetching}
            onClick={() => void sessionStatus.refetch()}
          >
            Try again
          </Button>
          <FinishSetupButton variant="outline" />
        </div>
      </div>
    );
  }
  // Loading, or on the way Home or to the setup session.
  if (mode !== 'choice' && mode !== 'manual') return <LoadingSetupFlow />;

  if (inferenceStepsOver) {
    if (cleanedSearchParams) return <LoadingSetupFlow />;
    return mode === 'manual' ? (
      <ManualSetupChecklist startGuided={startGuided} />
    ) : (
      <StepSetupMode
        modelSetup={status.modelSetup}
        savedProvider={status.setupNewState.modelProvider}
        startGuided={startGuided}
      />
    );
  }

  return (
    <div className="relative w-full">
      <AnimatePresence mode="wait" initial={false} custom={transitionDirection}>
        <motion.div
          key={step}
          custom={transitionDirection}
          variants={stepTransitionVariants}
          initial="enter"
          animate="center"
          exit="exit"
        >
          {step === 'welcome' ? (
            <StepWelcome
              onContinue={() => {
                trackWelcomeSeen.mutate();
                goToNextStep();
              }}
            />
          ) : step === 'inference' ? (
            <StepConfigureInference
              cloudEnabled={user?.cloudEnabled === true}
              onUseTrial={goToNextStep}
              onConfigureProvider={() =>
                goToStep('env-vars', { revisit: true })
              }
              onBack={canGoBack ? goToPreviousStep : undefined}
            />
          ) : (
            <StepInferenceProvider
              modelSetup={status.modelSetup}
              openRouterOauthStatus={entryContext.openrouterOauthStatus}
              openRouterOauthErrorReason={
                entryContext.openrouterOauthErrorReason
              }
              onContinue={() => {
                setPendingModelProvider(null);
                goToNextStep();
              }}
              onBack={canGoBack ? goToPreviousStep : undefined}
              onSelectedProviderChange={setPendingModelProvider}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
