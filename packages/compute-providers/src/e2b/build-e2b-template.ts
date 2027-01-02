import { Template, type LogEntry } from 'e2b';
import { WORKER_RUNTIME_SCHEMA_TAG } from '@roomote/types';

export const E2B_WORKER_TEMPLATE_NAME = 'roomote-worker';

export const E2B_TEMPLATE_DEFAULT_CPU_COUNT = 8;
export const E2B_TEMPLATE_DEFAULT_MEMORY_MB = 8_192;

export interface BuildE2bWorkerTemplateOptions {
  apiKey: string;
  domain?: string;
  imageRef: string;
  templateRef?: string;
  cpuCount?: number;
  memoryMB?: number;
  registryUsername?: string;
  registryPassword?: string;
  onBuildLog?: (logEntry: LogEntry) => void;
}

export interface BuiltE2bWorkerTemplate {
  templateRef: string;
  templateId: string;
  buildId: string;
  tags: string[];
}

export function deriveE2bWorkerTemplateRef(imageRef: string): string {
  const imageTag = imageRef.includes(':')
    ? imageRef.slice(imageRef.lastIndexOf(':') + 1)
    : 'latest';

  return `${E2B_WORKER_TEMPLATE_NAME}:${imageTag}-${WORKER_RUNTIME_SCHEMA_TAG}`;
}

export async function buildE2bWorkerTemplate(
  options: BuildE2bWorkerTemplateOptions,
): Promise<BuiltE2bWorkerTemplate> {
  const {
    apiKey,
    domain,
    imageRef,
    registryUsername,
    registryPassword,
    onBuildLog,
  } = options;

  if (!imageRef.includes('/')) {
    throw new Error(
      `E2B template builds need a registry-qualified worker image; got "${imageRef}"`,
    );
  }

  const templateRef =
    options.templateRef ?? deriveE2bWorkerTemplateRef(imageRef);

  console.log(
    `[buildE2bWorkerTemplate] Starting ${JSON.stringify({
      imageRef,
      templateRef,
      domain: domain ?? '(default)',
      hasRegistryCredentials: !!(registryUsername && registryPassword),
    })}`,
  );

  const template = Template()
    .fromImage(
      imageRef,
      registryUsername && registryPassword
        ? { username: registryUsername, password: registryPassword }
        : undefined,
    )
    .setUser('root')
    .runCmd('/usr/bin/docker compose version')
    .runCmd('service docker start && /usr/bin/docker info')
    .setUser('roomote')
    .setWorkdir('/home/roomote');

  const buildInfo = await Template.build(template, templateRef, {
    apiKey,
    ...(domain ? { domain } : {}),
    cpuCount: options.cpuCount ?? E2B_TEMPLATE_DEFAULT_CPU_COUNT,
    memoryMB: options.memoryMB ?? E2B_TEMPLATE_DEFAULT_MEMORY_MB,
    ...(onBuildLog ? { onBuildLogs: onBuildLog } : {}),
  });

  console.log(
    `[buildE2bWorkerTemplate] Build complete ${JSON.stringify({
      templateRef,
      templateId: buildInfo.templateId,
      buildId: buildInfo.buildId,
      tags: buildInfo.tags,
    })}`,
  );

  return {
    templateRef,
    templateId: buildInfo.templateId,
    buildId: buildInfo.buildId,
    tags: buildInfo.tags,
  };
}
