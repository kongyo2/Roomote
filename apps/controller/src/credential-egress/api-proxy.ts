import { setTimeout as delay } from 'node:timers/promises';

import { db, eq, taskRuns } from '@roomote/db/server';
import {
  isCredentialEgressBootstrapReady,
  publishCredentialEgressDelivery,
} from '@roomote/sdk/server';
import {
  activeRunStatuses,
  buildCredentialEgressServiceTokenEnv,
  credentialEgressProxyBaseUrl,
  CREDENTIAL_EGRESS_WORKLOAD_ENV,
  type ComputeProvider,
  type CredentialEgressWorkloadRegistration,
} from '@roomote/types';

import type { CredentialEgressLifecycle } from './lifecycle';

const BOOTSTRAP_ADMISSION_DEADLINE_MS = 20 * 60_000;
const BOOTSTRAP_POLL_MS = 500;

export function resolveCredentialEgressApiProxyBaseUrl(env: {
  TRPC_URL: string;
  R_CREDENTIAL_EGRESS_PROXY_HOST?: string;
}): string {
  return credentialEgressProxyBaseUrl(
    env.TRPC_URL,
    env.R_CREDENTIAL_EGRESS_PROXY_HOST,
  );
}

export function buildCredentialEgressApiProxyWorkerEnv(params: {
  registration: CredentialEgressWorkloadRegistration;
  baseUrl: string;
}): Record<string, string> {
  const { tokens, manifest } = buildCredentialEgressServiceTokenEnv(
    params.registration.substitutes,
    { baseUrl: params.baseUrl },
  );
  return {
    [CREDENTIAL_EGRESS_WORKLOAD_ENV.BASE_URL]: params.baseUrl,
    [CREDENTIAL_EGRESS_WORKLOAD_ENV.SERVICES]: JSON.stringify(manifest),
    ...tokens,
  };
}

type RefusedRegistration = Exclude<
  Awaited<ReturnType<CredentialEgressLifecycle['register']>>,
  { status: 'registered' }
>;

function describeRefusedAdmission(outcome: RefusedRegistration): string {
  if (outcome.status === 'failed') {
    return `Credential egress registration failed: ${outcome.error}. Integration keys could not be issued to this run; retry to start again.`;
  }
  switch (outcome.reason) {
    case 'no_grants':
      return 'Credential egress admission refused: the integration keys this run was starting with were revoked or expired during startup.';
    case 'run_not_eligible':
      return 'Credential egress admission refused: the run stopped, or its Session was archived or no longer belongs to the user who launched it, during startup.';
    case 'disabled':
    case 'unsupported_provider':
      return 'Credential egress admission refused: this deployment cannot deliver integration keys to this compute provider.';
  }
}

export interface ApiProxyAdmissionDependencies {
  isBootstrapReady: (runId: number, nonce: string) => Promise<boolean>;
  isRunActive: (runId: number) => Promise<boolean>;
  publish: (
    runId: number,
    registration: CredentialEgressWorkloadRegistration,
    environment: Record<string, string>,
    nonce: string,
  ) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

function productionDependencies(): ApiProxyAdmissionDependencies {
  return {
    isBootstrapReady: (runId, nonce) =>
      isCredentialEgressBootstrapReady(runId, nonce),
    isRunActive: async (runId) => {
      const run = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, runId),
        columns: { status: true },
      });
      return Boolean(
        run && activeRunStatuses.some((status) => status === run.status),
      );
    },
    publish: (runId, registration, environment, nonce) =>
      publishCredentialEgressDelivery(runId, registration, environment, nonce),
    sleep: (ms) => delay(ms),
    now: () => Date.now(),
  };
}

export async function admitCredentialEgressApiProxy(
  input: {
    lifecycle: CredentialEgressLifecycle;
    taskRun: { id: number; taskId: string };
    provider: ComputeProvider;
    nonce: string;
    baseUrl: string;
    resume?: boolean;
    signal?: AbortSignal;
  },
  deps: ApiProxyAdmissionDependencies = productionDependencies(),
): Promise<CredentialEgressWorkloadRegistration> {
  const deadline = deps.now() + BOOTSTRAP_ADMISSION_DEADLINE_MS;
  for (;;) {
    if (input.signal?.aborted) {
      throw new Error('Credential egress bootstrap admission aborted');
    }
    if (!(await deps.isRunActive(input.taskRun.id)))
      throw new Error('Credential egress bootstrap run is no longer active');
    if (await deps.isBootstrapReady(input.taskRun.id, input.nonce)) break;
    if (deps.now() >= deadline)
      throw new Error('Credential egress bootstrap admission timed out');
    await deps.sleep(BOOTSTRAP_POLL_MS);
  }

  if (input.signal?.aborted) {
    throw new Error('Credential egress bootstrap admission aborted');
  }

  const outcome = await input.lifecycle.register({
    taskRun: input.taskRun,
    provider: input.provider,
    resume: input.resume ?? false,
  });
  if (outcome.status !== 'registered')
    throw new Error(describeRefusedAdmission(outcome));

  try {
    await deps.publish(
      input.taskRun.id,
      outcome.workload,
      buildCredentialEgressApiProxyWorkerEnv({
        registration: outcome.workload,
        baseUrl: input.baseUrl,
      }),
      input.nonce,
    );
  } catch (error) {
    await input.lifecycle.terminate(
      input.taskRun.id,
      outcome.workload.workloadId,
      'provision_failed',
    );
    throw error;
  }
  input.lifecycle.startLeaseRenewal(
    input.taskRun.id,
    outcome.workload.workloadId,
  );
  return outcome.workload;
}
