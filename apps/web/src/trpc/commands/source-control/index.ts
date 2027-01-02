import { randomBytes } from 'node:crypto';

import { requestBrainBackfill } from '@roomote/sdk/server/request-instance-ping';
import * as Ado from '@roomote/ado';
import * as Bitbucket from '@roomote/bitbucket';
import * as Gitea from '@roomote/gitea';
import * as GitLab from '@roomote/gitlab';
import {
  buildSetupSourceControlStatus,
  getSetupSourceControlProvider,
  isLoopbackHostname,
  NON_SECRET_SOURCE_CONTROL_ENV_VAR_NAMES,
  type SetupSourceControlProviderStatus,
  type SetupSourceControlStatus,
  type PrAction,
  type SourceControlProvider,
  type SourceControlTokenBackedProvider,
} from '@roomote/types';
import {
  and,
  authAccounts,
  db,
  eq,
  environmentRepositoryMappings,
  environmentVariables,
  getDeploymentGitHubRoomoteMentionEnabled,
  getDeploymentMarkRoomotePrReadyAfterCleanReview,
  getDeploymentPrAction,
  resolveDeploymentEnvVar,
  repositories,
  sql,
  setDeploymentPrAction,
  setDeploymentGitHubRoomoteMentionEnabled,
  setDeploymentMarkRoomotePrReadyAfterCleanReview,
  type DatabaseOrTransaction,
} from '@roomote/db/server';

import type { UserAuthSuccess } from '@/types';

import { getRepositories } from '@/lib/server';
import { Env } from '@/lib/server/env';
import { getPublicAppUrl } from '@/lib/server/get-public-app-url';
import { enqueueAutomationSignalPrefetch } from '@roomote/sdk/server/automation-recommendations';

import {
  assertAdmin,
  deleteDeploymentEnvironmentVariables,
  getPersistedEnvironmentVariableValues,
  upsertDeploymentEnvironmentVariables,
} from '../environment-variables';
import { disableGitHubAppCommand } from '../github/mutations';

export async function getRepositoriesCommand(
  auth: UserAuthSuccess,
  input?: {
    includeEmptyState?: boolean;
    sourceControlProvider?: SourceControlProvider;
  },
) {
  if (input?.includeEmptyState) {
    return getRepositories(auth, {
      includeEmptyState: true,
      sourceControlProvider: input.sourceControlProvider,
    });
  }

  return getRepositories(auth, {
    sourceControlProvider: input?.sourceControlProvider,
  });
}

export async function getSourceControlConfigStatusCommand(
  auth: UserAuthSuccess,
): Promise<SetupSourceControlStatus> {
  assertAdmin(auth);

  const [persistedEnvVarNames, persistedEnvVarValues, gitlabBaseUrl] =
    await Promise.all([
      getPersistedEnvironmentVariableNames(),
      getPersistedEnvironmentVariableValues([
        ...NON_SECRET_SOURCE_CONTROL_ENV_VAR_NAMES,
      ]),
      resolveDeploymentEnvVar('GITLAB_BASE_URL'),
    ]);

  return buildSetupSourceControlStatus({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    persistedEnvVarValues,
    gitlabBaseUrl,
  });
}

async function getEnvironmentMappedRepositoryIds(): Promise<Set<string>> {
  const mappingRows = await db
    .select({ repositoryId: environmentRepositoryMappings.repositoryId })
    .from(environmentRepositoryMappings);

  return new Set(mappingRows.map((mapping) => mapping.repositoryId));
}

type WebhookSetupSummary<TFailed> =
  | {
      status: 'configured';
      created: number;
      updated: number;
      failed: TFailed[];
      skippedUnmapped: number;
      removed: number;
    }
  | { status: 'skipped'; reason: string };

type GitLabWebhookSetupSummary =
  WebhookSetupSummary<GitLab.GitLabWebhookEnsureResult>;
type GiteaWebhookSetupSummary =
  WebhookSetupSummary<Gitea.GiteaWebhookEnsureResult>;
type BitbucketWebhookSetupSummary =
  WebhookSetupSummary<Bitbucket.BitbucketWebhookEnsureResult>;
type AdoWebhookSetupSummary =
  WebhookSetupSummary<Ado.AdoServiceHookEnsureResult>;

async function configureScopedProviderWebhooks<
  TRepository extends { id: string },
  TTarget,
  TRemoveResult extends { status: string },
  TEnsureResult extends { status: 'created' | 'updated' | 'failed' },
>(params: {
  webhookUrl: string;
  repositories: TRepository[];
  toTarget: (repository: TRepository) => TTarget[];
  removeWebhooks: (args: {
    targets: TTarget[];
    webhookUrl: string;
  }) => Promise<TRemoveResult[]>;
  ensureWebhooks: (args: {
    targets: TTarget[];
    webhookUrl: string;
    secretToken: string;
  }) => Promise<TEnsureResult[]>;
  resolveSecretToken: (actorUserId: string) => Promise<string>;
  actorUserId: string;
  logPrefix: string;
  removalDescription: string;
  scopeToEnvironmentMappings?: boolean;
}): Promise<WebhookSetupSummary<TEnsureResult>> {
  const scopeToEnvironmentMappings = params.scopeToEnvironmentMappings ?? true;
  const mappedRepositoryIds = scopeToEnvironmentMappings
    ? await getEnvironmentMappedRepositoryIds()
    : new Set(params.repositories.map((repository) => repository.id));
  const mappedTargets = params.repositories
    .filter((repository) => mappedRepositoryIds.has(repository.id))
    .flatMap(params.toTarget);
  const unmappedTargets = params.repositories
    .filter((repository) => !mappedRepositoryIds.has(repository.id))
    .flatMap(params.toTarget);

  const removals =
    unmappedTargets.length > 0
      ? await params
          .removeWebhooks({
            targets: unmappedTargets,
            webhookUrl: params.webhookUrl,
          })
          .catch((error: unknown) => {
            console.warn(
              `${params.logPrefix} Failed to ${params.removalDescription}:`,
              error,
            );
            return [];
          })
      : [];
  const removed = removals.filter(
    (result) => result.status === 'removed',
  ).length;

  if (mappedTargets.length === 0) {
    return {
      status: 'configured',
      created: 0,
      updated: 0,
      failed: [],
      skippedUnmapped: unmappedTargets.length,
      removed,
    };
  }

  const secretToken = await params.resolveSecretToken(params.actorUserId);
  const results = await params.ensureWebhooks({
    targets: mappedTargets,
    webhookUrl: params.webhookUrl,
    secretToken,
  });

  return {
    status: 'configured',
    created: results.filter((result) => result.status === 'created').length,
    updated: results.filter((result) => result.status === 'updated').length,
    failed: results.filter((result) => result.status === 'failed'),
    skippedUnmapped: unmappedTargets.length,
    removed,
  };
}

function getSourceControlWebhookUrl(
  provider: 'gitlab' | 'gitea' | 'bitbucket' | 'ado',
): string | null {
  const trpcUrl = new URL(Env.TRPC_URL);
  const webhookBaseUrl = isLoopbackHostname(trpcUrl.hostname)
    ? getPublicAppUrl(Env)
    : Env.TRPC_URL;

  if (isLoopbackHostname(new URL(webhookBaseUrl).hostname)) {
    return null;
  }

  return new URL(`/api/webhooks/${provider}`, webhookBaseUrl).toString();
}

async function resolveOrCreateGitLabWebhookSecret(
  actorUserId: string,
): Promise<string> {
  const existingSecret = await resolveDeploymentEnvVar('GITLAB_WEBHOOK_SECRET');

  if (existingSecret?.trim()) {
    return existingSecret.trim();
  }

  const generatedSecret = randomBytes(32).toString('hex');

  await upsertDeploymentEnvironmentVariables(db, {
    userId: actorUserId,
    values: [{ name: 'GITLAB_WEBHOOK_SECRET', value: generatedSecret }],
  });

  return generatedSecret;
}

async function configureGitLabWebhooks(
  actorUserId: string,
  repositories: {
    id: string;
    externalRepoId: string | null;
    fullName: string;
  }[],
): Promise<GitLabWebhookSetupSummary> {
  const webhookUrl = getSourceControlWebhookUrl('gitlab');

  if (!webhookUrl) {
    return {
      status: 'skipped',
      reason:
        'No publicly reachable Roomote URL is configured, so GitLab webhooks were not set up.',
    };
  }

  return configureScopedProviderWebhooks({
    webhookUrl,
    repositories,
    toTarget: (repository) =>
      repository.externalRepoId?.trim()
        ? [
            {
              projectId: repository.externalRepoId,
              repositoryFullName: repository.fullName,
            },
          ]
        : [],
    removeWebhooks: ({ targets, webhookUrl }) =>
      GitLab.removeGitLabWebhooksForProjects({
        projects: targets,
        webhookUrl,
      }),
    ensureWebhooks: ({ targets, webhookUrl, secretToken }) =>
      GitLab.ensureGitLabWebhooksForProjects({
        projects: targets,
        webhookUrl,
        secretToken,
      }),
    resolveSecretToken: resolveOrCreateGitLabWebhookSecret,
    actorUserId,
    logPrefix: '[configureGitLabWebhooks]',
    removalDescription: 'remove webhooks from unmapped projects',
    scopeToEnvironmentMappings: false,
  });
}

async function resolveOrCreateGiteaWebhookSecret(
  actorUserId: string,
): Promise<string> {
  const existingSecret = await resolveDeploymentEnvVar('GITEA_WEBHOOK_SECRET');

  if (existingSecret?.trim()) {
    return existingSecret.trim();
  }

  const generatedSecret = randomBytes(32).toString('hex');

  await upsertDeploymentEnvironmentVariables(db, {
    userId: actorUserId,
    values: [{ name: 'GITEA_WEBHOOK_SECRET', value: generatedSecret }],
  });

  return generatedSecret;
}

async function configureGiteaWebhooks(
  actorUserId: string,
  repositories: { id: string; fullName: string }[],
): Promise<GiteaWebhookSetupSummary> {
  const webhookUrl = getSourceControlWebhookUrl('gitea');

  if (!webhookUrl) {
    return {
      status: 'skipped',
      reason:
        'No publicly reachable Roomote URL is configured, so Gitea webhooks were not set up.',
    };
  }

  return configureScopedProviderWebhooks({
    webhookUrl,
    repositories,
    toTarget: (repository) => [{ repositoryFullName: repository.fullName }],
    removeWebhooks: ({ targets, webhookUrl }) =>
      Gitea.removeGiteaWebhooksForRepositories({
        repositories: targets,
        webhookUrl,
      }),
    ensureWebhooks: ({ targets, webhookUrl, secretToken }) =>
      Gitea.ensureGiteaWebhooksForRepositories({
        repositories: targets,
        webhookUrl,
        secretToken,
      }),
    resolveSecretToken: resolveOrCreateGiteaWebhookSecret,
    actorUserId,
    logPrefix: '[configureGiteaWebhooks]',
    removalDescription: 'remove webhooks from unmapped repositories',
    scopeToEnvironmentMappings: false,
  });
}

async function resolveOrCreateBitbucketWebhookSecret(
  actorUserId: string,
): Promise<string> {
  const existingSecret = await resolveDeploymentEnvVar(
    'BITBUCKET_WEBHOOK_SECRET',
  );

  if (existingSecret?.trim()) {
    return existingSecret.trim();
  }

  const generatedSecret = randomBytes(32).toString('hex');

  await upsertDeploymentEnvironmentVariables(db, {
    userId: actorUserId,
    values: [{ name: 'BITBUCKET_WEBHOOK_SECRET', value: generatedSecret }],
  });

  return generatedSecret;
}

async function configureBitbucketWebhooks(
  actorUserId: string,
  repositories: { id: string; fullName: string }[],
): Promise<BitbucketWebhookSetupSummary> {
  const webhookUrl = getSourceControlWebhookUrl('bitbucket');

  if (!webhookUrl) {
    return {
      status: 'skipped',
      reason:
        'No publicly reachable Roomote URL is configured, so Bitbucket webhooks were not set up.',
    };
  }

  return configureScopedProviderWebhooks({
    webhookUrl,
    repositories,
    toTarget: (repository) => [{ repositoryFullName: repository.fullName }],
    removeWebhooks: ({ targets, webhookUrl }) =>
      Bitbucket.removeBitbucketWebhooksForRepositories({
        repositories: targets,
        webhookUrl,
      }),
    ensureWebhooks: ({ targets, webhookUrl, secretToken }) =>
      Bitbucket.ensureBitbucketWebhooksForRepositories({
        repositories: targets,
        webhookUrl,
        secretToken,
      }),
    resolveSecretToken: resolveOrCreateBitbucketWebhookSecret,
    actorUserId,
    logPrefix: '[configureBitbucketWebhooks]',
    removalDescription: 'remove webhooks from unmapped repositories',
    scopeToEnvironmentMappings: false,
  });
}

async function resolveOrCreateAdoWebhookSecret(
  actorUserId: string,
): Promise<string> {
  const existingSecret = await resolveDeploymentEnvVar('ADO_WEBHOOK_SECRET');

  if (existingSecret?.trim()) {
    return existingSecret.trim();
  }

  const generatedSecret = randomBytes(32).toString('hex');

  await upsertDeploymentEnvironmentVariables(db, {
    userId: actorUserId,
    values: [{ name: 'ADO_WEBHOOK_SECRET', value: generatedSecret }],
  });

  return generatedSecret;
}

function getAdoProjectId(permissions: unknown): string | null {
  if (typeof permissions !== 'object' || permissions === null) {
    return null;
  }

  const projectId = (permissions as { projectId?: unknown }).projectId;
  return typeof projectId === 'string' && projectId.trim() ? projectId : null;
}

async function configureAdoWebhooks(
  actorUserId: string,
  repositories: {
    id: string;
    externalRepoId: string | null;
    fullName: string;
    permissions: unknown;
  }[],
): Promise<AdoWebhookSetupSummary> {
  const webhookUrl = getSourceControlWebhookUrl('ado');

  if (!webhookUrl) {
    return {
      status: 'skipped',
      reason:
        'No publicly reachable Roomote URL is configured, so Azure DevOps service hooks were not set up.',
    };
  }

  return configureScopedProviderWebhooks({
    webhookUrl,
    repositories,
    toTarget: (repository) => {
      const repositoryId = repository.externalRepoId?.trim();
      const projectId = getAdoProjectId(repository.permissions);

      return repositoryId && projectId
        ? [
            {
              repositoryFullName: repository.fullName,
              repositoryId,
              projectId,
            },
          ]
        : [];
    },
    removeWebhooks: async ({ targets, webhookUrl }) => {
      const mappedRepositoryIds = await getEnvironmentMappedRepositoryIds();
      const retainProjectIds = new Set(
        repositories
          .filter((repository) => mappedRepositoryIds.has(repository.id))
          .map((repository) => getAdoProjectId(repository.permissions))
          .filter((projectId): projectId is string => Boolean(projectId)),
      );

      return Ado.removeAdoServiceHooksForRepositories({
        repositories: targets,
        webhookUrl,
        retainProjectIds,
      });
    },
    ensureWebhooks: ({ targets, webhookUrl, secretToken }) =>
      Ado.ensureAdoServiceHooksForRepositories({
        repositories: targets,
        webhookUrl,
        secretToken,
      }),
    resolveSecretToken: resolveOrCreateAdoWebhookSecret,
    actorUserId,
    logPrefix: '[configureAdoWebhooks]',
    removalDescription: 'remove service hooks from unmapped repositories',
    scopeToEnvironmentMappings: false,
  });
}

export async function syncRepositoriesCommand(
  auth: UserAuthSuccess,
  input: {
    provider: SourceControlTokenBackedProvider;
  },
) {
  try {
    assertAdmin(auth);

    switch (input.provider) {
      case 'gitlab': {
        const syncResult = await GitLab.syncGitLabRepositories({
          userId: auth.userId,
        });
        void enqueueAutomationSignalPrefetch(
          syncResult.repositories.map((repository) => repository.id),
        ).catch((error) =>
          console.error(
            '[source-control] Failed to enqueue GitLab signal prefetch:',
            error,
          ),
        );

        const webhooks = await configureGitLabWebhooks(
          auth.userId,
          syncResult.repositories,
        ).catch(
          (error: unknown): GitLabWebhookSetupSummary => ({
            status: 'skipped',
            reason: error instanceof Error ? error.message : String(error),
          }),
        );

        return { ...syncResult, webhooks };
      }
      case 'gitea': {
        const syncResult = await Gitea.syncGiteaRepositories({
          userId: auth.userId,
        });
        void enqueueAutomationSignalPrefetch(
          syncResult.repositories.map((repository) => repository.id),
        ).catch((error) =>
          console.error(
            '[source-control] Failed to enqueue Gitea signal prefetch:',
            error,
          ),
        );

        const webhooks = await configureGiteaWebhooks(
          auth.userId,
          syncResult.repositories,
        ).catch(
          (error: unknown): GiteaWebhookSetupSummary => ({
            status: 'skipped',
            reason: error instanceof Error ? error.message : String(error),
          }),
        );

        return { ...syncResult, webhooks };
      }
      case 'bitbucket': {
        const syncResult = await Bitbucket.syncBitbucketRepositories({
          userId: auth.userId,
        });
        void enqueueAutomationSignalPrefetch(
          syncResult.repositories.map((repository) => repository.id),
        ).catch((error) =>
          console.error(
            '[source-control] Failed to enqueue Bitbucket signal prefetch:',
            error,
          ),
        );

        const webhooks = await configureBitbucketWebhooks(
          auth.userId,
          syncResult.repositories,
        ).catch(
          (error: unknown): BitbucketWebhookSetupSummary => ({
            status: 'skipped',
            reason: error instanceof Error ? error.message : String(error),
          }),
        );

        return { ...syncResult, webhooks };
      }
      case 'ado': {
        const syncResult = await Ado.syncAdoRepositories({
          userId: auth.userId,
        });
        void enqueueAutomationSignalPrefetch(
          syncResult.repositories.map((repository) => repository.id),
        ).catch((error) =>
          console.error(
            '[source-control] Failed to enqueue ADO signal prefetch:',
            error,
          ),
        );

        const webhooks = await configureAdoWebhooks(
          auth.userId,
          syncResult.repositories,
        ).catch(
          async (error: unknown): Promise<AdoWebhookSetupSummary> => ({
            status: 'skipped',
            reason: await Ado.describeAdoApiError(error),
          }),
        );

        return { ...syncResult, webhooks };
      }
    }
  } catch (error) {
    console.error(
      `[syncRepositoriesCommand:${input.provider}] Unhandled error:`,
      error,
    );

    return {
      success: false as const,
      error:
        input.provider === 'ado'
          ? await Ado.describeAdoApiError(error)
          : error instanceof Error
            ? error.message
            : String(error),
    };
  }
}

export async function getPrActionCommand(auth: UserAuthSuccess) {
  assertAdmin(auth);

  return { prAction: await getDeploymentPrAction() };
}

export async function setPrActionCommand(
  auth: UserAuthSuccess,
  input: { prAction: PrAction },
) {
  assertAdmin(auth);

  return { prAction: await setDeploymentPrAction(input.prAction) };
}

export async function getMarkRoomotePrReadyAfterCleanReviewCommand(
  auth: UserAuthSuccess,
) {
  assertAdmin(auth);

  return {
    enabled: await getDeploymentMarkRoomotePrReadyAfterCleanReview(),
  };
}

export async function setMarkRoomotePrReadyAfterCleanReviewCommand(
  auth: UserAuthSuccess,
  input: { enabled: boolean },
) {
  assertAdmin(auth);

  return {
    enabled: await setDeploymentMarkRoomotePrReadyAfterCleanReview(
      input.enabled,
    ),
  };
}

export async function getGitHubRoomoteMentionCommand(auth: UserAuthSuccess) {
  assertAdmin(auth);

  return {
    enabled: await getDeploymentGitHubRoomoteMentionEnabled(),
  };
}

export async function setGitHubRoomoteMentionCommand(
  auth: UserAuthSuccess,
  input: { enabled: boolean },
) {
  assertAdmin(auth);

  return {
    enabled: await setDeploymentGitHubRoomoteMentionEnabled(input.enabled),
  };
}

async function getPersistedEnvironmentVariableNames(
  executor: DatabaseOrTransaction = db,
): Promise<string[]> {
  const envVarRows = await executor
    .select({ name: environmentVariables.name })
    .from(environmentVariables);

  return envVarRows.map((envVar) => envVar.name);
}

export async function saveSourceControlConfigValues(params: {
  executor: DatabaseOrTransaction;
  actorUserId: string;
  provider: SourceControlProvider;
  values?: Partial<Record<string, string>>;
}): Promise<SetupSourceControlProviderStatus> {
  const provider = getSetupSourceControlProvider(params.provider);
  const persistedEnvVarNames = await getPersistedEnvironmentVariableNames(
    params.executor,
  );
  const sourceControlSetup = buildSetupSourceControlStatus({
    runtimeEnv: process.env,
    persistedEnvVarNames,
    selectedProvider: params.provider,
  });
  const providerStatus = sourceControlSetup.providers.find(
    (candidate) => candidate.provider === params.provider,
  );

  if (!providerStatus) {
    throw new Error('Selected source-control provider is unavailable.');
  }

  const valuesToSave = providerStatus.fields.flatMap((field) => {
    const nextValue = params.values?.[field.envVarName]?.trim() ?? '';

    if (!nextValue) {
      return [];
    }

    return [
      {
        name: field.envVarName,
        value:
          field.envVarName === 'GITEA_BASE_URL'
            ? Gitea.normalizeGiteaBaseUrl(nextValue)
            : field.envVarName === 'GITLAB_BASE_URL'
              ? GitLab.normalizeGitLabBaseUrl(nextValue)
              : nextValue,
      },
    ];
  });

  const hasMissingRequiredValue = providerStatus.fields.some((field) => {
    const nextValue = params.values?.[field.envVarName]?.trim() ?? '';

    return (
      field.required !== false &&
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

  if (params.provider === 'bitbucket') {
    await deleteDeploymentEnvironmentVariables(params.executor, [
      'BITBUCKET_TOKEN',
      'BITBUCKET_USERNAME',
    ]);
  }

  if (valuesToSave.length > 0) {
    if (params.provider === 'ado') {
      const authMode =
        params.values?.['ADO_AUTH_MODE']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_AUTH_MODE')) ||
        (params.values?.['ADO_TOKEN']?.trim() ? 'pat' : 'entra');
      const usesEntraCredentials = Boolean(
        params.values?.['ADO_CLIENT_ID']?.trim() ||
        params.values?.['ADO_CLIENT_SECRET']?.trim() ||
        params.values?.['ADO_TENANT_ID']?.trim(),
      );
      await deleteDeploymentEnvironmentVariables(
        params.executor,
        authMode === 'pat'
          ? [
              'ADO_CLIENT_ID',
              'ADO_CLIENT_SECRET',
              'ADO_TENANT_ID',
              'ADO_LINKED_ACCOUNT_ID',
            ]
          : usesEntraCredentials
            ? ['ADO_TOKEN']
            : params.values?.['ADO_TOKEN']?.trim()
              ? ['ADO_CLIENT_ID', 'ADO_CLIENT_SECRET', 'ADO_TENANT_ID']
              : [],
      );
    }
    await upsertDeploymentEnvironmentVariables(params.executor, {
      userId: params.actorUserId,
      values: valuesToSave,
    });
  }

  return providerStatus;
}

export async function assertValidSourceControlConfigInput(params: {
  provider: SourceControlProvider;
  values?: Partial<Record<string, string>>;
  allowIncompleteDelegated?: boolean;
}): Promise<void> {
  const nextGitLabClientId =
    params.provider === 'gitlab'
      ? (params.values?.['GITLAB_CLIENT_ID']?.trim() ??
        (await resolveDeploymentEnvVar('GITLAB_CLIENT_ID')))
      : undefined;
  const nextGitLabClientSecret =
    params.provider === 'gitlab'
      ? (params.values?.['GITLAB_CLIENT_SECRET']?.trim() ??
        (await resolveDeploymentEnvVar('GITLAB_CLIENT_SECRET')))
      : undefined;
  const nextGiteaClientId =
    params.provider === 'gitea'
      ? (params.values?.['GITEA_CLIENT_ID']?.trim() ??
        (await resolveDeploymentEnvVar('GITEA_CLIENT_ID')))
      : undefined;
  const nextGiteaClientSecret =
    params.provider === 'gitea'
      ? (params.values?.['GITEA_CLIENT_SECRET']?.trim() ??
        (await resolveDeploymentEnvVar('GITEA_CLIENT_SECRET')))
      : undefined;
  const nextBitbucketClientId =
    params.provider === 'bitbucket'
      ? params.values?.['BITBUCKET_CLIENT_ID']?.trim() ||
        (await resolveDeploymentEnvVar('BITBUCKET_CLIENT_ID'))
      : undefined;
  const nextBitbucketClientSecret =
    params.provider === 'bitbucket'
      ? params.values?.['BITBUCKET_CLIENT_SECRET']?.trim() ||
        (await resolveDeploymentEnvVar('BITBUCKET_CLIENT_SECRET'))
      : undefined;
  const nextAdoToken =
    params.provider === 'ado'
      ? params.values?.['ADO_TOKEN']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_TOKEN'))
      : undefined;
  const nextAdoClientId =
    params.provider === 'ado'
      ? params.values?.['ADO_CLIENT_ID']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_CLIENT_ID'))
      : undefined;
  const nextAdoClientSecret =
    params.provider === 'ado'
      ? params.values?.['ADO_CLIENT_SECRET']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_CLIENT_SECRET'))
      : undefined;
  const nextAdoTenantId =
    params.provider === 'ado'
      ? params.values?.['ADO_TENANT_ID']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_TENANT_ID')) ||
        (await resolveDeploymentEnvVar('R_MICROSOFT_TENANT_ID'))
      : undefined;
  const nextAdoAuthMode =
    params.provider === 'ado'
      ? params.values?.['ADO_AUTH_MODE']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_AUTH_MODE')) ||
        (nextAdoToken ? 'pat' : 'entra')
      : undefined;
  const nextAdoLinkedAccountId =
    params.provider === 'ado'
      ? params.values?.['ADO_LINKED_ACCOUNT_ID']?.trim() ||
        (await resolveDeploymentEnvVar('ADO_LINKED_ACCOUNT_ID'))
      : undefined;

  if (
    params.provider === 'ado' &&
    (nextAdoAuthMode === 'pat'
      ? !nextAdoToken
      : !(nextAdoClientId && nextAdoClientSecret && nextAdoTenantId) ||
        (nextAdoAuthMode === 'delegated' &&
          !nextAdoLinkedAccountId &&
          !params.allowIncompleteDelegated))
  ) {
    throw new Error(
      nextAdoAuthMode === 'delegated'
        ? 'Connect an Azure DevOps account and provide the Microsoft Entra client ID, client secret, and tenant ID.'
        : 'Configure either an Azure DevOps access token or a Microsoft Entra client ID, client secret, and tenant ID.',
    );
  }

  if (
    params.provider === 'gitlab' &&
    !(nextGitLabClientId && nextGitLabClientSecret)
  ) {
    throw new Error('Configure the GitLab OAuth client ID and secret.');
  }

  if (
    params.provider === 'gitea' &&
    !(nextGiteaClientId && nextGiteaClientSecret)
  ) {
    throw new Error(
      'Configure the Gitea OAuth client ID and secret to continue.',
    );
  }

  if (
    params.provider === 'bitbucket' &&
    !(nextBitbucketClientId && nextBitbucketClientSecret)
  ) {
    throw new Error('Configure the Bitbucket OAuth consumer ID and secret.');
  }

  if (params.provider !== 'ado') {
    return;
  }

  const nextAdoOrganization =
    params.values?.['ADO_ORGANIZATION']?.trim() ||
    (await Ado.resolveAdoOrganization());

  if (!nextAdoOrganization) {
    return;
  }

  const nextAdoBaseUrl = params.values?.['ADO_BASE_URL']?.trim() || undefined;
  const assertValid = (validation: Ado.AdoTokenValidationResult) => {
    if (validation.status === 'invalid') {
      throw new Error(validation.error);
    }
  };

  if (nextAdoAuthMode === 'pat') {
    if (nextAdoToken) {
      assertValid(
        await Ado.validateAdoToken({
          token: nextAdoToken,
          organization: nextAdoOrganization,
          baseUrl: nextAdoBaseUrl,
        }),
      );
    }

    return;
  }

  if (nextAdoAuthMode === 'delegated') {
    if (nextAdoLinkedAccountId) {
      assertValid(
        await Ado.validateAdoDelegatedCredentials({
          linkedAccountId: nextAdoLinkedAccountId,
          clientId: nextAdoClientId ?? undefined,
          clientSecret: nextAdoClientSecret ?? undefined,
          tenantId: nextAdoTenantId ?? undefined,
          organization: nextAdoOrganization,
          baseUrl: nextAdoBaseUrl,
        }),
      );
    }

    return;
  }

  if (nextAdoClientId && nextAdoClientSecret && nextAdoTenantId) {
    assertValid(
      await Ado.validateAdoEntraCredentials({
        clientId: nextAdoClientId,
        clientSecret: nextAdoClientSecret,
        tenantId: nextAdoTenantId,
        organization: nextAdoOrganization,
        baseUrl: nextAdoBaseUrl,
      }),
    );
  }
}

export async function saveSourceControlConfigCommand(
  auth: UserAuthSuccess,
  input: {
    provider: SourceControlProvider;
    values?: Partial<Record<string, string>>;
  },
) {
  assertAdmin(auth);

  await assertValidSourceControlConfigInput({
    ...input,
    allowIncompleteDelegated: true,
  });

  const result = await db.transaction(async (tx) => {
    const providerStatus = await saveSourceControlConfigValues({
      executor: tx,
      actorUserId: auth.userId,
      provider: input.provider,
      values: input.values,
    });

    return {
      success: true as const,
      provider: input.provider,
      configSatisfied: providerStatus.configSatisfied,
    };
  });

  void requestBrainBackfill('source-control-connected');

  return result;
}

type ClearSourceControlConfigWarning = {
  kind: 'webhook_cleanup' | 'oauth_cleanup';
  repositoryId?: string;
  repositoryFullName?: string;
  message: string;
};

type ClearConfigRepository = {
  id: string;
  externalRepoId: string | null;
  fullName: string;
  permissions: unknown;
};

function cleanupWarning(
  kind: ClearSourceControlConfigWarning['kind'],
  error: unknown,
  repository?: Pick<ClearConfigRepository, 'id' | 'fullName'>,
): ClearSourceControlConfigWarning {
  return {
    kind,
    ...(repository
      ? {
          repositoryId: repository.id,
          repositoryFullName: repository.fullName,
        }
      : {}),
    message: error instanceof Error ? error.message : String(error),
  };
}

async function removeProviderHooks(
  provider: Exclude<SourceControlProvider, 'github'>,
  providerRepositories: ClearConfigRepository[],
): Promise<ClearSourceControlConfigWarning[]> {
  if (providerRepositories.length === 0) {
    return [];
  }

  const webhookUrl = getSourceControlWebhookUrl(provider);
  if (!webhookUrl) {
    return [
      cleanupWarning(
        'webhook_cleanup',
        new Error(
          'No publicly reachable Roomote URL is configured, so external hooks could not be removed automatically.',
        ),
      ),
    ];
  }

  try {
    const results = await (async () => {
      switch (provider) {
        case 'gitlab':
          return GitLab.removeGitLabWebhooksForProjects({
            projects: providerRepositories.flatMap((repository) =>
              repository.externalRepoId?.trim()
                ? [
                    {
                      projectId: repository.externalRepoId,
                      repositoryFullName: repository.fullName,
                    },
                  ]
                : [],
            ),
            webhookUrl,
          });
        case 'gitea':
          return Gitea.removeGiteaWebhooksForRepositories({
            repositories: providerRepositories.map((repository) => ({
              repositoryFullName: repository.fullName,
            })),
            webhookUrl,
          });
        case 'bitbucket':
          return Bitbucket.removeBitbucketWebhooksForRepositories({
            repositories: providerRepositories.map((repository) => ({
              repositoryFullName: repository.fullName,
            })),
            webhookUrl,
          });
        case 'ado':
          return Ado.removeAdoServiceHooksForRepositories({
            repositories: providerRepositories.flatMap((repository) => {
              const repositoryId = repository.externalRepoId?.trim();
              const projectId = getAdoProjectId(repository.permissions);
              return repositoryId && projectId
                ? [
                    {
                      repositoryFullName: repository.fullName,
                      repositoryId,
                      projectId,
                    },
                  ]
                : [];
            }),
            webhookUrl,
          });
      }
    })();

    return results.flatMap((result) => {
      if (result.status !== 'failed') {
        return [];
      }
      const repository = providerRepositories.find(
        (candidate) => candidate.fullName === result.repositoryFullName,
      );
      return [
        cleanupWarning(
          'webhook_cleanup',
          new Error(result.error ?? 'External hook cleanup failed.'),
          repository,
        ),
      ];
    });
  } catch (error) {
    return [cleanupWarning('webhook_cleanup', error)];
  }
}

async function deleteProviderOAuthConnection(
  provider: SourceControlProvider,
): Promise<ClearSourceControlConfigWarning[]> {
  try {
    switch (provider) {
      case 'gitlab':
        await GitLab.deleteGitLabOAuthConnection();
        GitLab.clearGitLabDeploymentUserCache();
        break;
      case 'gitea':
        await Gitea.deleteGiteaOAuthConnection();
        Gitea.clearGiteaDeploymentUserCache();
        break;
      case 'bitbucket':
        await Bitbucket.deleteBitbucketOAuthConnection();
        Bitbucket.clearBitbucketDeploymentUserCache();
        break;
      case 'github':
      case 'ado':
        break;
    }
    return [];
  } catch (error) {
    return [cleanupWarning('oauth_cleanup', error)];
  }
}

export async function clearSourceControlConfigCommand(
  auth: UserAuthSuccess,
  input: { provider: SourceControlProvider },
) {
  assertAdmin(auth);

  const provider = getSetupSourceControlProvider(input.provider);
  const envVarNames = [
    ...new Set(provider.fields.flatMap((field) => field.acceptedEnvVarNames)),
  ];
  if (input.provider === 'gitlab') {
    envVarNames.push('GITLAB_TOKEN');
  } else if (input.provider === 'gitea') {
    envVarNames.push('GITEA_TOKEN');
  } else if (input.provider === 'bitbucket') {
    envVarNames.push(
      'BITBUCKET_OAUTH',
      'BITBUCKET_TOKEN',
      'BITBUCKET_USERNAME',
    );
  }

  const persistedEnvVarNames = new Set(
    await getPersistedEnvironmentVariableNames(),
  );
  const hasPersistedEnvironmentVariables = envVarNames.some((name) =>
    persistedEnvVarNames.has(name),
  );
  const hasPersistedOAuthConnection = hasPersistedEnvironmentVariables
    ? false
    : input.provider === 'gitlab'
      ? Boolean(await GitLab.getGitLabOAuthConnection())
      : input.provider === 'gitea'
        ? Boolean(await Gitea.getGiteaOAuthConnection())
        : input.provider === 'bitbucket'
          ? Boolean(await Bitbucket.getBitbucketOAuthConnection())
          : false;
  if (!hasPersistedOAuthConnection && !hasPersistedEnvironmentVariables) {
    return {
      success: true as const,
      provider: input.provider,
      warnings: [],
    };
  }

  const [providerRepositories, persistedValues] = await Promise.all([
    db.query.repositories.findMany({
      where: eq(repositories.sourceControlProvider, input.provider),
      columns: {
        id: true,
        externalRepoId: true,
        fullName: true,
        permissions: true,
      },
    }),
    input.provider === 'ado'
      ? getPersistedEnvironmentVariableValues(['ADO_LINKED_ACCOUNT_ID'])
      : Promise.resolve({} as Record<string, string>),
  ]);

  const adoLinkedAccountId = persistedValues['ADO_LINKED_ACCOUNT_ID'];
  const now = new Date();

  const warnings = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('setup-complete'))`,
    );
    if (input.provider === 'github') {
      const disableResult = await disableGitHubAppCommand(auth);
      if (!disableResult.success) {
        throw new Error(disableResult.error);
      }
    }

    const cleanupWarnings =
      input.provider === 'github'
        ? []
        : await removeProviderHooks(input.provider, providerRepositories);
    cleanupWarnings.push(
      ...(await deleteProviderOAuthConnection(input.provider)),
    );

    await deleteDeploymentEnvironmentVariables(tx, envVarNames);
    await tx
      .update(repositories)
      .set({ isActive: false, updatedAt: now })
      .where(eq(repositories.sourceControlProvider, input.provider));

    if (input.provider === 'ado' && adoLinkedAccountId) {
      await tx
        .delete(authAccounts)
        .where(
          and(
            eq(authAccounts.providerId, 'ado'),
            eq(authAccounts.accountId, adoLinkedAccountId),
          ),
        );
    }
    return cleanupWarnings;
  });

  return {
    success: true as const,
    provider: input.provider,
    warnings,
  };
}
