'use client';

import { useUser } from '../useUser';

export function useLLMEnhancedFeatures() {
  void useUser();

  return {
    enabled: true,
    setEnabled: () => {},
    isLoading: false,
    isUpdating: false,
    isPersonalUser: false,
    canUpdate: false,
  };
}
