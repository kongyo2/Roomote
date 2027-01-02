'use client';

import { useQuery } from '@tanstack/react-query';

import { useTRPC } from '@/trpc/client';

export function useJudgmentModelSettings() {
  const trpc = useTRPC();

  return useQuery(trpc.taskModels.judgment.get.queryOptions());
}
