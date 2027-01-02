import * as Sentry from '@sentry/nextjs';
import {
  filterServiceCredentialTelemetry,
  isServiceCredentialRoute,
} from '@/lib/server/service-credential-telemetry';

import {
  isWebSentryEnabled,
  resolveWebSentryEnvironment,
  resolveWebSentryRelease,
} from '@/lib/sentry-config';

export const onRequestError: typeof Sentry.captureRequestError = async (
  ...args
) => {
  if (isServiceCredentialRoute(args[1].path)) return;
  return Sentry.captureRequestError(...args);
};

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { bootstrapWebRuntimeEnv } =
      await import('@/lib/server/bootstrap-runtime-env');

    await bootstrapWebRuntimeEnv();

    void import('@/trpc/commands/compute/compute-provisioning')
      .then(({ reconcileComputeProvisioningOnStartup }) =>
        reconcileComputeProvisioningOnStartup(),
      )
      .catch((error) => {
        console.error(
          `[instrumentation] Hosted worker artifact reconciliation failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  const environment = resolveWebSentryEnvironment();
  const release = resolveWebSentryRelease();

  if (process.env.NEXT_RUNTIME === 'nodejs') {
    Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      enabled: isWebSentryEnabled(),
      environment,
      release,

      tracesSampleRate: 1,

      debug: false,

      maxValueLength: 8192,
      beforeSend: filterServiceCredentialTelemetry,
      beforeSendTransaction: filterServiceCredentialTelemetry,
    });
  }

  if (process.env.NEXT_RUNTIME === 'edge') {
    Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      enabled: isWebSentryEnabled(),
      environment,
      release,
      tracesSampleRate: 1,
      debug: false,
      maxValueLength: 8192,
      beforeSend: filterServiceCredentialTelemetry,
      beforeSendTransaction: filterServiceCredentialTelemetry,
    });
  }
}
