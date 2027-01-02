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
  const sessionStatus = useQuery(
    trpc.setup.sessionStatus.queryOptions(undefined, {
      enabled:
        isSignedIn && isAdmin && setupStatus.data?.setupCompletedAt == null,
      staleTime: 0,
      refetchOnMount: 'always',
    }),
  );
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
    syncUrl:
      !setupStatus.isLoading &&
      setupStatus.data?.setupCompletedAt == null &&
      mode === 'choice',
  });
  const isError = flowStatusIsError && !status;

  const selectedModelProvider =
    pendingModelProvider ?? status?.setupNewState.modelProvider;

  useEffect(() => {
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

  const inferenceStepsOver =
    !setupAlreadyCompleted &&
    (mode === 'manual' ||
      (mode === 'choice' && status?.modelSetup.setupSatisfied === true));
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
