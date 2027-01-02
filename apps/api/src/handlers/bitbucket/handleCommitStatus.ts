import type { FailedCiRun } from '@roomote/cloud-agents/server';
import {
  getBitbucketPipeline,
  getBitbucketPipelineByBuildNumber,
  getBitbucketPipelineFailureEvidence,
  getBitbucketPipelineResultName,
  getBitbucketPipelineWebUrl,
  resolveBitbucketInstanceHost,
  stripUuidBraces,
} from '@roomote/bitbucket';
import { and, db, eq, or, repositories } from '@roomote/db/server';
import {
  launchCiFailureTriageForFailedRun,
  isCiFailureTriageRepositoryEnabled,
} from '@roomote/sdk/server';

import { logApiError } from '../../logging';
import type { WebhookResponse } from '../../types';
import { pickHostScopedRepository, toHostFromUrl } from '../utils';
import type { BitbucketCommitStatusWebhook } from './types';

function stripGitRef(refName: string | null | undefined): string {
  return (refName ?? '').trim().replace(/^refs\/heads\//, '');
}

function normalizeHost(host: string | null | undefined): string {
  return (host ?? '').trim().toLowerCase();
}

function isBitbucketPipelineStatusHost(
  statusHost: string | null | undefined,
  configuredHost: string,
): boolean {
  const status = normalizeHost(statusHost);
  const configured = normalizeHost(configuredHost);
  if (!status || !configured) {
    return false;
  }
  if (status === configured) {
    return true;
  }
  if (status === `www.${configured}` || configured === `www.${status}`) {
    return true;
  }
  return false;
}

export function parseBitbucketPipelineIdentityFromUrl(
  url: string | null | undefined,
  configuredHost?: string | null,
): { buildNumber?: number; pipelineUuid?: string } {
  const href = (url ?? '').trim();
  if (!href) {
    return {};
  }

  if (configuredHost !== undefined && configuredHost !== null) {
    const statusHost = toHostFromUrl(href);
    if (!isBitbucketPipelineStatusHost(statusHost, configuredHost)) {
      return {};
    }
  }

  const uuidMatch = href.match(
    /pipelines\/(?:results\/|home#!\/results\/)(\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?)/i,
  );
  if (uuidMatch?.[1]) {
    return { pipelineUuid: stripUuidBraces(uuidMatch[1]) };
  }

  const buildMatch =
    href.match(
      /pipelines\/(?:home#!\/*results\/|results\/)(\d+)(?:\b|[/?#]|$)/i,
    ) || href.match(/addon\/pipelines\/[^#]*#!\/results\/(\d+)(?:\b|[/?#]|$)/i);
  if (buildMatch?.[1]) {
    return { buildNumber: Number(buildMatch[1]) };
  }

  return {};
}

export async function handleBitbucketCommitStatus(
  payload: BitbucketCommitStatusWebhook,
): Promise<WebhookResponse> {
  const status = payload.commit_status;
  const state = (status.state ?? '').trim().toUpperCase();
  if (state !== 'FAILED') {
    return {
      status: 'ok',
      message: `Ignoring non-failure Bitbucket commit status: ${status.state ?? 'unknown'}`,
    };
  }

  let configuredHost: string;
  try {
    configuredHost = await resolveBitbucketInstanceHost();
  } catch (error) {
    logApiError('[Bitbucket] Failed to resolve Bitbucket instance host', error);
    return {
      status: 'ok',
      message:
        'Ignoring Bitbucket commit status because the instance host is unavailable',
    };
  }

  const identity = parseBitbucketPipelineIdentityFromUrl(
    status.url,
    configuredHost,
  );
  if (
    identity.pipelineUuid === undefined &&
    identity.buildNumber === undefined
  ) {
    return {
      status: 'ok',
      message:
        'Ignoring failed Bitbucket commit status that is not a Pipelines result URL on the configured host',
    };
  }

  const externalRepoId = payload.repository.uuid
    ? stripUuidBraces(payload.repository.uuid)
    : payload.repository.id !== undefined
      ? String(payload.repository.id).replace(/^\{|\}$/g, '')
      : null;
  const fullName = payload.repository.full_name?.trim();
  if (!externalRepoId && !fullName) {
    return {
      status: 'ok',
      message: 'Ignoring Bitbucket commit status without a repository identity',
    };
  }

  const webhookHost = toHostFromUrl(
    payload.repository.links?.html?.href ??
      status.links?.self?.href ??
      status.url ??
      '',
  );

  const repoRows = await db.query.repositories.findMany({
    where: and(
      eq(repositories.sourceControlProvider, 'bitbucket'),
      eq(repositories.isActive, true),
      fullName && externalRepoId
        ? or(
            eq(repositories.externalRepoId, externalRepoId),
            eq(repositories.fullName, fullName),
          )
        : externalRepoId
          ? eq(repositories.externalRepoId, externalRepoId)
          : eq(repositories.fullName, fullName!),
    ),
  });
  const repo = pickHostScopedRepository(repoRows, webhookHost);

  if (!repo) {
    return {
      status: 'ok',
      message: `No active Bitbucket repository for [${externalRepoId ?? 'unknown'}, ${fullName ?? 'unknown'}]`,
    };
  }

  if (!(await isCiFailureTriageRepositoryEnabled(repo.id)))
    return {
      status: 'ok',
      message: 'Repository is disabled or outside the CI failure triage scope',
    };
  const defaultBranch = stripGitRef(repo.defaultBranch) || 'main';
  let headBranch = stripGitRef(status.refname);
  let headSha = (status.commit?.hash ?? '').trim();
  let pipelineUuid = identity.pipelineUuid;
  let buildNumber = identity.buildNumber;
  let runUrl = (status.url ?? '').trim();
  let workflowName = (status.name ?? '').trim() || 'pipeline';

  let pipeline = null;
  try {
    pipeline =
      pipelineUuid !== undefined
        ? await getBitbucketPipeline({
            repositoryFullName: repo.fullName,
            pipelineUuid,
          })
        : await getBitbucketPipelineByBuildNumber({
            repositoryFullName: repo.fullName,
            branch: headBranch || defaultBranch,
            buildNumber: buildNumber!,
          });

    if (
      !pipeline &&
      buildNumber !== undefined &&
      headBranch !== defaultBranch
    ) {
      pipeline = await getBitbucketPipelineByBuildNumber({
        repositoryFullName: repo.fullName,
        branch: defaultBranch,
        buildNumber,
      });
    }
  } catch (error) {
    logApiError(
      `[Bitbucket] Failed to inspect pipeline for status ${status.key ?? status.name ?? 'unknown'}`,
      error,
    );
    return {
      status: 'ok',
      message:
        'Ignoring failed Bitbucket commit status that could not be resolved to a Pipeline',
    };
  }

  if (!pipeline) {
    return {
      status: 'ok',
      message:
        'Ignoring failed Bitbucket commit status that could not be resolved to a Pipeline',
    };
  }

  const result = getBitbucketPipelineResultName(pipeline);
  if (result !== 'FAILED' && result !== 'ERROR') {
    return {
      status: 'ok',
      message: `Ignoring Bitbucket pipeline that is not failed: ${result || 'unknown'}`,
    };
  }

  headBranch =
    stripGitRef(pipeline.target?.ref_name) || headBranch || defaultBranch;
  headSha = (pipeline.target?.commit?.hash ?? headSha).trim();
  pipelineUuid = stripUuidBraces(pipeline.uuid);
  buildNumber = pipeline.build_number ?? buildNumber;
  runUrl = getBitbucketPipelineWebUrl({
    repositoryFullName: repo.fullName,
    pipeline,
  });
  workflowName =
    pipeline.target?.selector?.pattern?.trim() ||
    pipeline.target?.selector?.type?.trim() ||
    workflowName;

  if (!headBranch) {
    return {
      status: 'ok',
      message: 'Ignoring Bitbucket commit status without a branch ref',
    };
  }

  if (headBranch !== defaultBranch) {
    return {
      status: 'ok',
      message: 'Ignoring Bitbucket pipeline outside the default branch',
    };
  }

  if (!headSha) {
    return {
      status: 'ok',
      message: 'Ignoring Bitbucket pipeline without a head SHA',
    };
  }

  if (!runUrl) {
    runUrl = getBitbucketPipelineWebUrl({
      repositoryFullName: repo.fullName,
      pipeline: {
        uuid: pipelineUuid ? `{${pipelineUuid}}` : '{unknown}',
        build_number: buildNumber,
      },
    });
  }

  const failureEvidence = await getBitbucketPipelineFailureEvidence({
    repositoryFullName: repo.fullName,
    pipelineUuid,
  }).catch((error) => {
    logApiError(
      `[Bitbucket] Failed to fetch pipeline evidence for ${pipelineUuid}`,
      error,
    );
    return null;
  });

  const failedRun: FailedCiRun = {
    provider: 'bitbucket',
    repositoryId: repo.id,
    repositoryFullName: repo.fullName,
    repositoryHost: repo.host,
    externalRepoId: repo.externalRepoId,
    defaultBranch,
    headBranch,
    headSha,
    workflowOrPipelineName: workflowName,
    runId: pipelineUuid ?? String(buildNumber),
    runUrl,
    ...(failureEvidence ? { failureEvidence } : {}),
  };

  return launchCiFailureTriageForFailedRun(failedRun);
}
