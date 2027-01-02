'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useUser } from '@/hooks/useUser';
import { useTRPC } from '@/trpc/client';
import { Zap } from '@/components/system';

import { AutomationRecommendations } from './AutomationRecommendations';
import { SetupSessionActionCard } from './SetupSessionActionCard';

export function SetupAutomationRecommendationsCard({
  forceVisible = false,
  onResolved,
}: {
  forceVisible?: boolean;
  onResolved?: () => void;
} = {}) {
  const trpc = useTRPC();
  const { user } = useUser();
  const [dismissed, setDismissed] = useState(false);
  const status = useQuery(
    trpc.setupNew.status.queryOptions(undefined, {
      refetchInterval: (query) => {
        const recommendationStatus =
          query.state.data?.setupNewState.automationRecommendations?.status;
        return recommendationStatus === undefined ||
          recommendationStatus === 'pending'
          ? 2_000
          : false;
      },
    }),
  );
  const recommendations = status.data?.setupNewState.automationRecommendations;
  const setupSession = status.data?.setupNewState.setupSession;
  const hasSynchronizedRepository =
    status.data?.sourceControlSetup.providers.some(
      (provider) => provider.connected && (provider.repositoryCount ?? 0) > 0,
    );
  const integrationDiscoveryComplete = Boolean(
    setupSession && setupSession.integrationDiscoveryCompletedAt !== null,
  );
  const starterDecisionComplete = Boolean(setupSession?.starterTaskSelection);

  if (
    dismissed ||
    user?.isAdmin !== true ||
    (!forceVisible &&
      (!hasSynchronizedRepository ||
        !integrationDiscoveryComplete ||
        !starterDecisionComplete)) ||
    recommendations?.status !== 'ready' ||
    recommendations.dismissed ||
    (recommendations.applicationState ?? 'pending') !== 'pending'
  ) {
    return null;
  }

  return (
    <SetupSessionActionCard
      title="I found some stuff to automate"
      icon={<Zap />}
      intro="Looking at your repos, I recommend enabling these to run in the background and do work on your behalf."
    >
      <AutomationRecommendations
        onContinue={() => {
          setDismissed(true);
          onResolved?.();
        }}
      />
    </SetupSessionActionCard>
  );
}
