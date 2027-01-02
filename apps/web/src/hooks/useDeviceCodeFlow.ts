'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryKey, UseMutationOptions } from '@tanstack/react-query';
import { toast } from 'sonner';

type DeviceCodeStartResult = {
  userCode: string;
  verificationUrl: string;
  intervalMs: number;
  expiresInMs: number;
};

type DeviceCodePollFailureReason = 'blocked' | 'expired';

type DeviceCodePollResult =
  | { status: 'pending'; intervalMs?: number }
  | { status: 'success' }
  | { status: 'failed'; error: string; reason?: DeviceCodePollFailureReason };

type StartMutationHandlers<TAuth> = {
  onSuccess: (result: TAuth) => void;
  onError: (error: unknown) => void;
};

type UseDeviceCodeFlowConfig<
  TAuth extends DeviceCodeStartResult,
  TPollInput,
> = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected?: () => void | Promise<void>;
  startMutationOptions: (handlers: StartMutationHandlers<TAuth>) => object;
  pollMutationOptions: () => object;
  getPollInput: (auth: TAuth) => TPollInput;
  invalidateQueryKeys: () => QueryKey[];
  successToast: string;
  copy: {
    expired: string;
    startFailed: string;
    pollFailed: string;
  };
};

export function useDeviceCodeFlow<
  TAuth extends DeviceCodeStartResult,
  TPollInput,
>(config: UseDeviceCodeFlowConfig<TAuth, TPollInput>) {
  const {
    open,
    onOpenChange,
    onConnected,
    getPollInput,
    invalidateQueryKeys,
    successToast,
    copy,
  } = config;
  const queryClient = useQueryClient();
  const [deviceAuth, setDeviceAuth] = useState<TAuth | null>(null);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failureReason, setFailureReason] =
    useState<DeviceCodePollFailureReason | null>(null);
  const generationRef = useRef(0);

  const startMutation = useMutation(
    config.startMutationOptions({
      onSuccess: (result) => {
        setDeviceAuth(result);
        setError(null);
      },
      onError: (startError) => {
        setError(
          startError instanceof Error ? startError.message : copy.startFailed,
        );
      },
    }) as UseMutationOptions<TAuth, Error, void>,
  );

  const pollMutation = useMutation(
    config.pollMutationOptions() as UseMutationOptions<
      DeviceCodePollResult,
      Error,
      TPollInput
    >,
  );

  useEffect(() => {
    if (!open) {
      generationRef.current += 1;
      setPolling(false);
      setDeviceAuth(null);
      setError(null);
      setFailureReason(null);
      if (startMutation.isError) {
        startMutation.reset();
      }
      return;
    }

    if (!deviceAuth && !startMutation.isPending && !startMutation.isError) {
      startMutation.mutate();
    }
  }, [open, deviceAuth, startMutation]);

  useEffect(() => {
    if (!open || !deviceAuth) {
      return;
    }

    const generation = ++generationRef.current;
    const isCurrent = () => generationRef.current === generation;
    const expiresAt = Date.now() + deviceAuth.expiresInMs;
    setPolling(true);

    const fail = (
      message: string,
      reason: DeviceCodePollFailureReason | null = null,
    ) => {
      generationRef.current += 1;
      setPolling(false);
      setError(message);
      setFailureReason(reason);
    };

    const poll = async () => {
      let intervalMs = deviceAuth.intervalMs;

      while (isCurrent()) {
        if (Date.now() >= expiresAt) {
          fail(copy.expired, 'expired');
          return;
        }

        const result = await pollMutation.mutateAsync(getPollInput(deviceAuth));

        if (!isCurrent()) {
          return;
        }

        if (result.status === 'success') {
          generationRef.current += 1;
          setPolling(false);
          toast.success(successToast);
          await Promise.all(
            invalidateQueryKeys().map((queryKey) =>
              queryClient.invalidateQueries({ queryKey }),
            ),
          );
          await onConnected?.();
          onOpenChange(false);
          return;
        }

        if (result.status === 'failed') {
          fail(result.error, result.reason ?? null);
          return;
        }

        if (result.intervalMs) {
          intervalMs = result.intervalMs;
        }

        const remainingMs = expiresAt - Date.now();
        if (remainingMs <= 0) {
          fail(copy.expired, 'expired');
          return;
        }

        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(intervalMs, remainingMs)),
        );
      }
    };

    void poll().catch((pollError: unknown) => {
      if (!isCurrent()) {
        return;
      }
      fail(pollError instanceof Error ? pollError.message : copy.pollFailed);
    });

    return () => {
      if (isCurrent()) {
        generationRef.current += 1;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, deviceAuth]);

  function handleOpenChange(next: boolean) {
    if (!next) {
      generationRef.current += 1;
      setPolling(false);
    }
    onOpenChange(next);
  }

  function restart() {
    generationRef.current += 1;
    setPolling(false);
    setDeviceAuth(null);
    setError(null);
    setFailureReason(null);
    startMutation.reset();
    startMutation.mutate();
  }

  return {
    deviceAuth,
    error,
    failureReason,
    polling,
    isStartPending: startMutation.isPending,
    handleOpenChange,
    restart,
  };
}
