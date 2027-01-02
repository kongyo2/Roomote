import { db, eq, taskRuns } from '@roomote/db/server';
import type { ComputeProvider } from '@roomote/types';

import type { CredentialEgressLifecycle } from './lifecycle';

type HostedWorkerLaunchResult = { commandId?: string };

export async function prepareHostedWorkerLaunch(input: {
  credentialEgress?: CredentialEgressLifecycle;
  taskRun: Parameters<CredentialEgressLifecycle['planApiProxy']>[0]['taskRun'];
  provider: ComputeProvider;
}) {
  const plan = await input.credentialEgress?.planApiProxy({
    taskRun: input.taskRun,
    provider: input.provider,
  });

  return async function launchHostedWorker<
    TResult extends HostedWorkerLaunchResult,
  >(
    environment: Record<string, string>,
    launch: (environment: Record<string, string>) => Promise<TResult>,
    admissionSignal?: AbortSignal,
  ): Promise<TResult> {
    const result = await launch({
      ...environment,
      ...plan?.bootstrapEnv,
    });

    if (result.commandId) {
      await db
        .update(taskRuns)
        .set({ sandboxCmdId: result.commandId })
        .where(eq(taskRuns.id, input.taskRun.id));
    }

    await plan?.admit(admissionSignal);

    return result;
  };
}
