import type http from 'node:http';

import { captureWorkerException } from '../monitoring/sentry';

import { startMultiplexAuthProxy } from './auth-proxy';

export async function startPortProxies(config: {
  proxyPorts: Record<string, number>;
  appPorts: Record<string, number>;
  taskId: string;
  publicKey: string;
  unauthenticatedPorts?: Set<string>;
  subdomains?: Record<string, string>;
  wildcardPrefixPorts?: Set<string>;
  authCookieName?: string;
  authBypassPaths?: Record<string, string[]>;
  authBypassHeaderValue?: string;
  authBypassHeaderName?: string;
}): Promise<{
  servers: http.Server[];
  stop: () => Promise<void>;
}> {
  const {
    proxyPorts,
    appPorts,
    taskId,
    publicKey,
    unauthenticatedPorts,
    subdomains,
    wildcardPrefixPorts,
    authCookieName,
    authBypassPaths,
    authBypassHeaderValue,
    authBypassHeaderName,
  } = config;

  const proxyPortValues = new Set(Object.values(proxyPorts));

  if (proxyPortValues.size === 0) {
    console.log('[port-proxy] No proxied ports configured, nothing to start');
    return { servers: [], stop: async () => {} };
  }

  if (proxyPortValues.size > 1) {
    console.warn(
      `[port-proxy] Multiple proxy ports found (${[...proxyPortValues].join(', ')}), expected single multiplex port`,
    );
  }

  const multiplexPort = [...proxyPortValues][0]!;

  const portMapping: Record<string, number> = {};

  for (const [portName, proxyPort] of Object.entries(proxyPorts)) {
    if (proxyPort === multiplexPort) {
      const appPort = appPorts[portName];

      if (appPort !== undefined) {
        portMapping[portName] = appPort;
      } else {
        console.warn(
          `[port-proxy] No app port found for ${portName}, skipping`,
        );
      }
    }
  }

  if (Object.keys(portMapping).length === 0) {
    console.log('[port-proxy] No valid port mappings, nothing to start');
    return { servers: [], stop: async () => {} };
  }

  const portNames = Object.keys(portMapping);

  console.log(
    `[port-proxy] Starting multiplex proxy on :${multiplexPort} for ports: ${portNames.join(', ')}`,
  );

  try {
    const server = await startMultiplexAuthProxy({
      listenPort: multiplexPort,
      portMapping,
      publicKey,
      taskId,
      unauthenticatedPorts,
      subdomains,
      wildcardPrefixPorts,
      authCookieName,
      authBypassPaths,
      authBypassHeaderValue,
      authBypassHeaderName,
    });

    return {
      servers: [server],
      stop: async () => {
        console.log('[port-proxy] Stopping multiplex port proxy');

        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      },
    };
  } catch (error) {
    captureWorkerException(error, { stage: 'startPortProxies', taskId });

    console.error(
      `[port-proxy] Failed to start multiplex proxy: ${error instanceof Error ? error.message : String(error)}`,
    );

    return { servers: [], stop: async () => {} };
  }
}
