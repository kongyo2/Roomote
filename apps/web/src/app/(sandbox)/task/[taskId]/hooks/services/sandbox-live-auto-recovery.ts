const DEFAULT_ATTEMPT_THROTTLE_MS = 5_000;
const DEFAULT_BACKGROUND_RETRY_INTERVAL_MS = 60_000;

interface StartSandboxLiveAutoRecoveryOptions {
  isEligible: () => boolean;
  triggerReconnect: () => void;
  attemptThrottleMs?: number;
  backgroundRetryIntervalMs?: number;
}

export function startSandboxLiveAutoRecovery({
  isEligible,
  triggerReconnect,
  attemptThrottleMs = DEFAULT_ATTEMPT_THROTTLE_MS,
  backgroundRetryIntervalMs = DEFAULT_BACKGROUND_RETRY_INTERVAL_MS,
}: StartSandboxLiveAutoRecoveryOptions): () => void {
  let lastAttemptAt = Number.NEGATIVE_INFINITY;

  const attempt = () => {
    if (!isEligible()) {
      return;
    }

    const now = Date.now();

    if (now - lastAttemptAt < attemptThrottleMs) {
      return;
    }

    lastAttemptAt = now;
    triggerReconnect();
  };

  const handleOnline = () => {
    attempt();
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      attempt();
    }
  };

  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const backgroundRetryInterval = setInterval(
    attempt,
    backgroundRetryIntervalMs,
  );

  return () => {
    window.removeEventListener('online', handleOnline);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    clearInterval(backgroundRetryInterval);
  };
}
