import {
  RunStatus,
  environmentConfigSchema,
  type EnvironmentConfig,
  LEGACY_SANDBOX_GUI_NAMED_PORT_NAME,
  isSnapshotResumable,
  slugToPortKey,
} from '@roomote/types';
import {
  type TaskRun,
  taskRuns,
  desc,
  environments,
  eq,
} from '@roomote/db/server';

import { db } from '../lib/db';
import { logger, escapeForLog } from '../lib/logger';

export type ResolverIdentifier = { taskId: string };

export interface ResolvedRequest {
  status:
    | 'active'
    | 'redirect'
    | 'redirect_to_direct'
    | 'gone'
    | 'not_found'
    | 'sandbox_unavailable'
    | 'resumable';
  sandboxUrl?: string;
  redirectUrl?: string;
  directUrl?: string;
  taskRun: TaskRun | null;
  requiresAuth: boolean;
  hasAuthProxy: boolean;
  taskId?: string;
  error?: string;
  snapshotId?: string;
  snapshotCreatedAt?: Date;
  wildcardPrefix?: boolean;
  authBypassPaths?: string[];
  authBypassHeaderValue?: string;
  authBypassHeaderName?: string;
  requestedPortKey?: string;
}

function resolveRuntimeEnvironmentConfig(
  config: unknown,
): EnvironmentConfig | undefined {
  if (!config) {
    return undefined;
  }

  const runtimeConfig = environmentConfigSchema.safeParse(config);

  if (runtimeConfig.success) {
    return runtimeConfig.data;
  }

  logger.warn(
    { issues: runtimeConfig.error.issues },
    'Failed to parse environment config for preview proxy resolution',
  );
  return undefined;
}

export async function resolveRequest(
  identifier: ResolverIdentifier,
  portName: string,
): Promise<ResolvedRequest> {
  const requestedPortKey = slugToPortKey(portName);

  if (requestedPortKey === LEGACY_SANDBOX_GUI_NAMED_PORT_NAME) {
    return {
      status: 'not_found',
      taskRun: null,
      requiresAuth: true,
      hasAuthProxy: false,
      requestedPortKey,
      error: `Port "${portName}" is no longer available through preview-proxy.`,
    };
  }

  try {
    const taskRun = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.taskId, identifier.taskId),
      orderBy: desc(taskRuns.createdAt),
    });

    const identifierLog = { taskId: escapeForLog(identifier.taskId) };

    if (!taskRun) {
      logger.info(identifierLog, 'Run not found');

      return {
        status: 'not_found',
        taskRun: null,
        requiresAuth: true,
        hasAuthProxy: false,
        requestedPortKey,
      };
    }

    const taskId = taskRun.taskId ?? undefined;

    const portConfig = await checkPortConfig(taskRun, portName);

    if (!portConfig.isProxied) {
      if (
        taskRun.status === RunStatus.Running ||
        taskRun.status === RunStatus.Idle
      ) {
        const directUrl = getSandboxUrl(taskRun, portName);

        if (!directUrl) {
          logger.info(
            {
              ...identifierLog,
              portName: escapeForLog(portName),
            },
            'Unproxied port not found in machineDomains',
          );

          return {
            status: 'not_found',
            error: `Port "${portName}" not found for run`,
            taskRun,
            taskId,
            requiresAuth: true,
            hasAuthProxy: false,
          };
        }

        logger.info(
          {
            ...identifierLog,
            portName: escapeForLog(portName),
            directUrl: escapeForLog(directUrl),
          },
          'Unproxied port: will redirect to direct URL after auth',
        );

        return {
          status: 'redirect_to_direct',
          directUrl,
          taskRun,
          taskId,
          requiresAuth: portConfig.requiresAuth,
          hasAuthProxy: false,
          wildcardPrefix: portConfig.wildcardPrefix,
          requestedPortKey,
        };
      }

      logger.info(
        {
          ...identifierLog,
          portName: escapeForLog(portName),
          status: taskRun.status,
        },
        'Unproxied port requested but sandbox not active',
      );

      return {
        status: 'not_found',
        error: `Port "${portName}" is not available through preview-proxy.`,
        taskRun,
        taskId,
        requiresAuth: true,
        hasAuthProxy: false,
        requestedPortKey,
      };
    }

    if (
      taskRun.status === RunStatus.Running ||
      taskRun.status === RunStatus.Idle
    ) {
      const sandboxUrl = getSandboxUrl(taskRun, portName);

      if (!sandboxUrl) {
        logger.info(
          {
            ...identifierLog,
            portName: escapeForLog(portName),
            availablePorts: taskRun.machineDomains
              ? Object.keys(taskRun.machineDomains)
              : [],
          },
          'Port not found for run',
        );

        return {
          status: 'not_found',
          error: `Port "${portName}" not found for run`,
          taskRun,
          taskId,
          requiresAuth: true,
          hasAuthProxy: false,
        };
      }

      const portKey = slugToPortKey(portName);
      const proxyPorts = taskRun.proxyPorts as Record<string, unknown> | null;
      const hasAuthProxy =
        portKey === 'EDITOR' || (proxyPorts != null && portKey in proxyPorts);

      return {
        status: 'active',
        sandboxUrl,
        taskRun,
        taskId,
        requiresAuth: portConfig.requiresAuth,
        hasAuthProxy,
        wildcardPrefix: portConfig.wildcardPrefix,
        authBypassPaths: portConfig.authBypassPaths,
        authBypassHeaderValue: taskRun.authBypassValue ?? undefined,
        authBypassHeaderName: taskRun.authBypassHeaderName ?? undefined,
        requestedPortKey,
      };
    }

    if (
      taskRun.status === RunStatus.Completed ||
      taskRun.status === RunStatus.Canceled
    ) {
      logger.info(
        { ...identifierLog, status: taskRun.status },
        'Run completed or canceled',
      );

      const canAutoResume =
        taskRun.snapshotId != null &&
        isSnapshotResumable(taskRun.snapshotCreatedAt, taskRun.vendor);

      if (canAutoResume) {
        logger.info(
          {
            ...identifierLog,
            snapshotId: taskRun.snapshotId,
            snapshotCreatedAt: taskRun.snapshotCreatedAt,
          },
          'Run is resumable from snapshot',
        );

        return {
          status: 'resumable',
          taskRun,
          taskId,
          snapshotId: taskRun.snapshotId!,
          snapshotCreatedAt: taskRun.snapshotCreatedAt!,
          requiresAuth: true,
          hasAuthProxy: false,
          requestedPortKey,
        };
      }

      return {
        status: 'gone',
        taskRun,
        taskId,
        requiresAuth: true,
        hasAuthProxy: false,
        requestedPortKey,
      };
    }

    logger.info(
      { ...identifierLog, status: taskRun.status },
      'Sandbox unavailable',
    );

    return {
      status: 'sandbox_unavailable',
      taskRun,
      taskId,
      requiresAuth: true,
      hasAuthProxy: false,
      requestedPortKey,
    };
  } catch (err) {
    logger.error(
      { error: err, taskId: escapeForLog(identifier.taskId) },
      'Error resolving sandbox URL',
    );

    return {
      status: 'not_found',
      error: 'Internal error resolving sandbox',
      taskRun: null,
      requiresAuth: true,
      hasAuthProxy: false,
      requestedPortKey,
    };
  }
}

interface PortAuthResult {
  requiresAuth: boolean;
  isProxied: boolean;
  wildcardPrefix: boolean;
  authBypassPaths?: string[];
}

function uniqueNonEmptyPaths(paths: Array<string | undefined>): string[] {
  return [...new Set(paths.filter((path): path is string => Boolean(path)))];
}

async function checkPortConfig(
  taskRun: TaskRun,
  portName: string,
): Promise<PortAuthResult> {
  const portKey = slugToPortKey(portName);

  if (portKey === 'EDITOR') {
    return { requiresAuth: true, isProxied: true, wildcardPrefix: false };
  }

  if (portKey === 'SANDBOX_SERVER') {
    return { requiresAuth: false, isProxied: true, wildcardPrefix: false };
  }

  const environmentId = (taskRun.payload as { environmentId?: string } | null)
    ?.environmentId;

  if (!environmentId) {
    return { requiresAuth: true, isProxied: true, wildcardPrefix: false };
  }

  const environment = await db.query.environments.findFirst({
    where: eq(environments.id, environmentId),
  });
  const environmentConfig = resolveRuntimeEnvironmentConfig(
    environment?.config,
  );

  const portConfig = environmentConfig?.ports?.find(
    (port) => port.name.toUpperCase() === portKey,
  );

  if (!portConfig) {
    return {
      requiresAuth: true,
      isProxied: true,
      wildcardPrefix: false,
    };
  }

  const authBypassPaths = uniqueNonEmptyPaths([
    ...(portConfig.auth_bypass_paths ?? []),
  ]);

  return {
    requiresAuth: portConfig.unauthenticated !== true,
    isProxied: portConfig.proxied !== false,
    wildcardPrefix: portConfig.wildcard_prefix === true,
    authBypassPaths: authBypassPaths.length > 0 ? authBypassPaths : undefined,
  };
}

function getSandboxUrl(
  taskRun: {
    machineDomains: Record<string, string> | null;
    machineDomain?: string | null;
  },
  portName: string,
): string | null {
  const portKey = slugToPortKey(portName);

  if (taskRun.machineDomains && typeof taskRun.machineDomains === 'object') {
    const url = taskRun.machineDomains[portKey];
    if (url) return url;
  }

  if (portName === 'default' && taskRun.machineDomain) {
    return taskRun.machineDomain;
  }

  return null;
}
