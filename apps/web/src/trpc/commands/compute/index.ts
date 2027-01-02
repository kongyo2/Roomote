import {
  db,
  deploymentSettings,
  environmentVariables,
  purgeSavedDeploymentWorkerImage,
  and,
  eq,
  inArray,
  isNull,
  sql,
  type DatabaseOrTransaction,
} from '@roomote/db/server';
import {
  buildSetupComputeStatus,
  deriveWorkerImageFromReleaseVersion,
  getSetupComputeProvider,
  getComputeFieldValidationError,
  isAutoProvisionedComputeArtifactField,
  isComputeCredentialField,
  isComputeInfrastructureField,
  isRequiredComputeField,
  isSetupProvisionableComputeProvider,
  NON_SECRET_COMPUTE_ENV_VAR_NAMES,
  normalizeDeploymentComputeConfig,
  presentSetupNewComputeProvisioning,
  resolveDerivedModalBaseImageRef,
  SHARED_WORKER_IMAGE_ENV_VAR,
  type ComputeProvider,
  type DeploymentComputeConfig,
  type SetupComputeStatus,
  type SetupNewComputeProvisioningState,
  type SetupProvisionableComputeProvider,
} from '@roomote/types';

import { requestDockerEnvironmentValidation } from '@roomote/sdk/server/docker-environment-validation';
import type { DockerEnvironmentValidationResult } from '@roomote/compute-providers';

import type { UserAuthSuccess } from '@/types';

import {
  assertAdmin,
  getPersistedEnvironmentVariableNames,
  getPersistedEnvironmentVariableValues,
  upsertDeploymentEnvironmentVariables,
} from '../environment-variables';
import {
  acquireComputeProvisioningLock,
  getPersistedComputeProvisioning,
  persistComputeProvisioning,
  prepareComputeProvisioningStart,
  runComputeProvisioning,
} from './compute-provisioning';

export async function getPersistedRuntimeComputeConfig(
  executor: DatabaseOrTransaction = db,
): Promise<DeploymentComputeConfig> {
  const [settings] = await executor
    .select({ runtimeComputeConfig: deploymentSettings.runtimeComputeConfig })
    .from(deploymentSettings)
    .where(eq(deploymentSettings.id, 'default'))
    .limit(1);

  return normalizeDeploymentComputeConfig(settings?.runtimeComputeConfig);
}

export async function savePersistedRuntimeComputeConfig(
  runtimeComputeConfig: DeploymentComputeConfig,
  executor: DatabaseOrTransaction = db,
) {
  await executor
    .insert(deploymentSettings)
    .values({
      id: 'default',
      runtimeComputeConfig,
    })
    .onConflictDoUpdate({
      target: deploymentSettings.id,
      set: {
        runtimeComputeConfig,
        updatedAt: new Date(),
      },
    });

  return runtimeComputeConfig;
}

function resolveEffectiveWorkerImageForSave(
  submittedWorkerImage: string | null,
): string | undefined {
  return (
    process.env[SHARED_WORKER_IMAGE_ENV_VAR]?.trim() ||
    submittedWorkerImage ||
    deriveWorkerImageFromReleaseVersion(process.env) ||
    undefined
  );
}

export async function getComputeStatusCommand(auth: UserAuthSuccess): Promise<
  SetupComputeStatus & {
    provisioning: Partial<
      Record<
        SetupProvisionableComputeProvider,
        SetupNewComputeProvisioningState | null
      >
    >;
  }
> {
  assertAdmin(auth);

  await purgeSavedDeploymentWorkerImage();

  const [
    persistedEnvVarNames,
    persistedEnvVarValues,
    persistedComputeConfig,
    e2bProvisioning,
    daytonaProvisioning,
    blaxelProvisioning,
    azureProvisioning,
  ] = await Promise.all([
    getPersistedEnvironmentVariableNames(),
    getPersistedEnvironmentVariableValues([
      ...NON_SECRET_COMPUTE_ENV_VAR_NAMES,
    ]),
    getPersistedRuntimeComputeConfig(),
    getPersistedComputeProvisioning('e2b'),
    getPersistedComputeProvisioning('daytona'),
    getPersistedComputeProvisioning('blaxel'),
    getPersistedComputeProvisioning('azure'),
  ]);

  return {
    ...buildSetupComputeStatus({
      runtimeEnv: process.env,
      persistedEnvVarNames,
      persistedEnvVarValues,
      persistedComputeConfig,
    }),
    provisioning: {
      e2b: presentSetupNewComputeProvisioning(e2bProvisioning),
      daytona: presentSetupNewComputeProvisioning(daytonaProvisioning),
      blaxel: presentSetupNewComputeProvisioning(blaxelProvisioning),
      azure: presentSetupNewComputeProvisioning(azureProvisioning),
    },
  };
}

export async function saveComputeConfigCommand(
  auth: UserAuthSuccess,
  input: {
    provider: ComputeProvider;
    values?: Partial<Record<string, string>>;
  },
) {
  assertAdmin(auth);

  const { userId } = auth;
  const provider = getSetupComputeProvider(input.provider);

  const provisioningToStart = await db.transaction(async (tx) => {
    await purgeSavedDeploymentWorkerImage(tx);

    const [persistedComputeConfig, persistedEnvVarNames] = await Promise.all([
      getPersistedRuntimeComputeConfig(tx),
      getPersistedEnvironmentVariableNames(tx),
    ]);

    const submittedWorkerImage =
      input.values?.[SHARED_WORKER_IMAGE_ENV_VAR]?.trim() || null;
    const effectiveSubmittedWorkerImage = process.env[
      SHARED_WORKER_IMAGE_ENV_VAR
    ]?.trim()
      ? null
      : submittedWorkerImage;

    const computeStatus = buildSetupComputeStatus({
      runtimeEnv: process.env,
      persistedEnvVarNames,
      persistedComputeConfig,
      selectedProvider: input.provider,
    });
    const providerStatus = computeStatus.providers.find(
      (candidate) => candidate.provider === input.provider,
    );

    if (!providerStatus) {
      throw new Error('Selected sandbox provider is unavailable.');
    }

    const derivedInfraDefaults = new Map<string, string>();

    if (input.provider === 'modal') {
      const baseImageField = providerStatus.fields.find(
        (field) => field.envVarName === 'MODAL_BASE_IMAGE_REF',
      );
      const derivedBaseImageRef = resolveDerivedModalBaseImageRef({
        ...process.env,
        DOCKER_WORKER_IMAGE: resolveEffectiveWorkerImageForSave(
          effectiveSubmittedWorkerImage,
        ),
      });

      if (
        baseImageField &&
        !baseImageField.runtimeSatisfied &&
        !baseImageField.savedSatisfied &&
        derivedBaseImageRef
      ) {
        derivedInfraDefaults.set('MODAL_BASE_IMAGE_REF', derivedBaseImageRef);
      }
    }

    const valuesToSave: Array<{ name: string; value: string }> = [];
    const envVarsToClear: string[] = [];

    for (const field of providerStatus.fields) {
      if (field.runtimeSatisfied) {
        continue;
      }

      if (isAutoProvisionedComputeArtifactField(field)) {
        continue;
      }

      const submitted =
        field.envVarName === 'MODAL_BASE_IMAGE_REF'
          ? ''
          : (input.values?.[field.envVarName]?.trim() ?? '');
      const validationError = getComputeFieldValidationError(field, submitted);
      if (validationError) {
        throw new Error(validationError);
      }
      const nextValue =
        submitted ||
        (isComputeInfrastructureField(field)
          ? (derivedInfraDefaults.get(field.envVarName) ?? '')
          : '');

      if (!(nextValue.length > 0)) {
        if (
          field.secret !== true &&
          !isRequiredComputeField(field) &&
          field.savedSatisfied
        ) {
          envVarsToClear.push(field.envVarName);
        }
        continue;
      }

      valuesToSave.push({ name: field.envVarName, value: nextValue });
    }

    const hasMissingRequiredValue = providerStatus.fields.some((field) => {
      if (isComputeInfrastructureField(field)) {
        return false;
      }

      const nextValue = input.values?.[field.envVarName]?.trim() ?? '';

      return (
        isRequiredComputeField(field) &&
        !field.runtimeSatisfied &&
        !field.savedSatisfied &&
        nextValue.length === 0
      );
    });

    if (hasMissingRequiredValue) {
      throw new Error(
        `Enter the required ${provider.label} configuration values to continue.`,
      );
    }

    if (valuesToSave.length > 0) {
      await upsertDeploymentEnvironmentVariables(tx, {
        userId,
        values: valuesToSave,
      });
    }

    if (envVarsToClear.length > 0) {
      await tx
        .delete(environmentVariables)
        .where(
          and(
            isNull(environmentVariables.userId),
            inArray(environmentVariables.name, envVarsToClear),
          ),
        );
    }

    if (isSetupProvisionableComputeProvider(input.provider)) {
      const provisionableProvider = input.provider;
      const credentialsAvailable = providerStatus.fields
        .filter(
          (field) =>
            isComputeCredentialField(field) && isRequiredComputeField(field),
        )
        .every(
          (field) =>
            field.runtimeSatisfied ||
            field.savedSatisfied ||
            (input.values?.[field.envVarName]?.trim() ?? '').length > 0,
        );

      if (credentialsAvailable) {
        await acquireComputeProvisioningLock(provisionableProvider, tx);
        const existingState = await getPersistedComputeProvisioning(
          provisionableProvider,
          tx,
        );
        const provisioning = await prepareComputeProvisioningStart({
          provider: provisionableProvider,
          providerStatus,
          existingState,
          dockerWorkerImage: resolveEffectiveWorkerImageForSave(
            effectiveSubmittedWorkerImage,
          ),
          runtimeEnv: process.env,
          markPending: (nextState) =>
            persistComputeProvisioning(provisionableProvider, nextState, tx),
        });

        if (provisioning.start) {
          return provisioning.start;
        }
      }
    }

    return null;
  });

  if (provisioningToStart) {
    void runComputeProvisioning({
      userId,
      ...provisioningToStart,
    });
  }
}

export async function clearComputeConfigCommand(
  auth: UserAuthSuccess,
  input: { provider: ComputeProvider },
) {
  assertAdmin(auth);

  const provider = getSetupComputeProvider(input.provider);
  const providerEnvVarNames = provider.fields.map((field) => field.envVarName);

  if (providerEnvVarNames.length === 0) {
    return;
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(environmentVariables)
      .where(
        and(
          isNull(environmentVariables.userId),
          inArray(environmentVariables.name, providerEnvVarNames),
        ),
      );

    await tx
      .update(deploymentSettings)
      .set({
        runtimeComputeConfig: sql`jsonb_set(${deploymentSettings.runtimeComputeConfig}, '{defaultProvider}', 'null'::jsonb)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deploymentSettings.id, 'default'),
          sql`${deploymentSettings.runtimeComputeConfig}->>'defaultProvider' = ${input.provider}`,
        ),
      );
  });
}

export async function setDefaultComputeProviderCommand(
  auth: UserAuthSuccess,
  input: { provider: ComputeProvider },
) {
  assertAdmin(auth);

  return db.transaction(async (tx) => {
    await purgeSavedDeploymentWorkerImage(tx);

    const [persistedComputeConfig, persistedEnvVarNames] = await Promise.all([
      getPersistedRuntimeComputeConfig(tx),
      getPersistedEnvironmentVariableNames(tx),
    ]);
    const computeStatus = buildSetupComputeStatus({
      runtimeEnv: process.env,
      persistedEnvVarNames,
      persistedComputeConfig,
      selectedProvider: input.provider,
    });
    const providerStatus = computeStatus.providers.find(
      (candidate) => candidate.provider === input.provider,
    );

    if (!providerStatus) {
      throw new Error('Selected sandbox provider is unavailable.');
    }

    if (!providerStatus.configSatisfied) {
      throw new Error(
        `Configure ${providerStatus.label} before making it the default sandbox provider.`,
      );
    }

    const runtimeComputeConfig = normalizeDeploymentComputeConfig({
      ...persistedComputeConfig,
      defaultProvider: input.provider,
    });

    await savePersistedRuntimeComputeConfig(runtimeComputeConfig, tx);

    return { runtimeComputeConfig };
  });
}

export async function validateDockerEnvironmentCommand(
  auth: UserAuthSuccess,
): Promise<
  | { status: 'completed'; result: DockerEnvironmentValidationResult }
  | { status: 'unavailable'; message: string }
> {
  assertAdmin(auth);

  try {
    const result = await requestDockerEnvironmentValidation({
      ...(process.env.DOCKER_WORKER_IMAGE
        ? { image: process.env.DOCKER_WORKER_IMAGE }
        : {}),
    });

    return { status: 'completed', result };
  } catch (error) {
    console.warn(
      `[validateDockerEnvironment] validation request failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return {
      status: 'unavailable',
      message:
        'The validation service did not respond. Make sure the background worker (bullmq) service is running, then try again.',
    };
  }
}

export async function setLocalDockerEnabledCommand(
  auth: UserAuthSuccess,
  input: { enabled: boolean },
) {
  assertAdmin(auth);

  return db.transaction(async (tx) => {
    const currentConfig = await getPersistedRuntimeComputeConfig(tx);
    const excludedProviders = new Set(currentConfig.excludedProviders);

    if (input.enabled) {
      excludedProviders.delete('docker');
    } else {
      excludedProviders.add('docker');
    }

    const runtimeComputeConfig = normalizeDeploymentComputeConfig({
      ...currentConfig,
      defaultProvider:
        !input.enabled && currentConfig.defaultProvider === 'docker'
          ? null
          : currentConfig.defaultProvider,
      excludedProviders: Array.from(excludedProviders),
    });

    await savePersistedRuntimeComputeConfig(runtimeComputeConfig, tx);
    return { runtimeComputeConfig };
  });
}
