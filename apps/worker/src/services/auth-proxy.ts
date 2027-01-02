import http from 'node:http';
import { appendFile } from 'node:fs/promises';
import net from 'node:net';
import type { Socket } from 'node:net';
import httpProxy from 'http-proxy';
import jwt from 'jsonwebtoken';
import { PRODUCT_NAME, slugToPortKey } from '@roomote/types';

import { captureWorkerException } from '../monitoring/sentry';

const ISSUER = 'rcc';

const DEFAULT_COOKIE_NAME = 'preview_auth';

export const PROXY_ACCESS_LOG_PATH = '/tmp/proxy-access.log';

const LOOPBACK_ADDRESSES = ['127.0.0.1', '[::1]'] as const;

export const loopbackCache = new Map<number, string>();

export function testConnection(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const cleanHost = host.replace(/^\[|\]$/g, '');

    const sock = net.connect({ host: cleanHost, port }, () => {
      sock.destroy();
      resolve(true);
    });

    sock.on('error', () => {
      sock.destroy();
      resolve(false);
    });

    sock.setTimeout(500, () => {
      sock.destroy();
      resolve(false);
    });
  });
}

export async function resolveLoopback(port: number): Promise<string> {
  const cached = loopbackCache.get(port);

  if (cached) {
    return cached;
  }

  for (const addr of LOOPBACK_ADDRESSES) {
    if (await testConnection(addr, port)) {
      loopbackCache.set(port, addr);
      console.log(`[auth-proxy] Resolved port ${port} -> ${addr}`);
      return addr;
    }
  }

  return LOOPBACK_ADDRESSES[0];
}

export function clearLoopbackCache(port: number): void {
  loopbackCache.delete(port);
}

type ProxyKind = 'auth-proxy' | 'multiplex-auth-proxy';

interface AccessLogContext {
  startTime: bigint;
  req: http.IncomingMessage;
  proxy: ProxyKind;
  taskId: string;
  targetPort?: number;
  portName?: string;
  skipAuth?: boolean;
  upstreamStatusCode?: number;
  upstreamError?: string;
  upstreamTarget?: string;
  clientError?: string;
  outcome?: string;
  logged?: boolean;
}

interface WsAccessLogContext {
  startTime: bigint;
  req: http.IncomingMessage;
  proxy: ProxyKind;
  taskId: string;
  targetPort?: number;
  portName?: string;
  skipAuth?: boolean;
  upstreamTarget?: string;
  routeKind?: 'direct' | 'wildcard' | 'subdomain_rewrite';
  effectiveForwardedHost?: string;
  originHost?: string;
  logged?: boolean;
}

function getHeaderValue(
  headers: http.IncomingHttpHeaders,
  key: string,
): string | undefined {
  const value = headers[key.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

function getOriginHost(
  origin: string | string[] | undefined,
): string | undefined {
  if (!origin) return undefined;
  const rawOrigin = Array.isArray(origin) ? origin[0] : origin;
  if (!rawOrigin) return undefined;
  try {
    return new URL(rawOrigin).host;
  } catch {
    return undefined;
  }
}

function writeProxyAccessLog(fields: Record<string, unknown>): void {
  const line =
    JSON.stringify({
      timestamp: new Date().toISOString(),
      ...fields,
    }) + '\n';

  void appendFile(PROXY_ACCESS_LOG_PATH, line).catch((error) => {
    captureWorkerException(error, {
      filePath: PROXY_ACCESS_LOG_PATH,
      stage: 'authProxy.writeAccessLog',
    });
    console.error(
      `[auth-proxy] Failed to write access log: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  });
}

function createHttpAccessLog(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  fields: {
    proxy: ProxyKind;
    taskId: string;
    targetPort?: number;
    portName?: string;
    skipAuth?: boolean;
  },
): AccessLogContext {
  const ctx: AccessLogContext = {
    startTime: process.hrtime.bigint(),
    req,
    ...fields,
  };

  res.on('finish', () => {
    emitHttpAccessLog(ctx, res);
  });

  res.on('close', () => {
    if (!res.writableFinished) {
      ctx.clientError = 'connection_closed';
      emitHttpAccessLog(ctx, res);
    }
  });

  return ctx;
}

function emitHttpAccessLog(
  ctx: AccessLogContext,
  res: http.ServerResponse,
): void {
  if (ctx.logged) return;
  ctx.logged = true;

  const durationMs = Number(process.hrtime.bigint() - ctx.startTime) / 1e6;

  writeProxyAccessLog({
    type: 'access',
    proxy: ctx.proxy,
    taskId: ctx.taskId,
    method: ctx.req.method,
    path: ctx.req.url,
    host: getHeaderValue(ctx.req.headers, 'host') || 'unknown',
    requestId: getHeaderValue(ctx.req.headers, 'x-request-id'),
    traceparent: getHeaderValue(ctx.req.headers, 'traceparent'),
    flyRequestId: getHeaderValue(ctx.req.headers, 'fly-request-id'),
    statusCode: res.statusCode,
    clientError: ctx.clientError,
    upstreamStatusCode: ctx.upstreamStatusCode,
    upstreamError: ctx.upstreamError,
    upstreamTarget: ctx.upstreamTarget,
    durationMs: Math.round(durationMs),
    outcome: ctx.outcome || 'unknown',
    portName: ctx.portName,
    targetPort: ctx.targetPort,
    skipAuth: ctx.skipAuth,
  });
}

function createWsAccessLog(
  req: http.IncomingMessage,
  fields: {
    proxy: ProxyKind;
    taskId: string;
    targetPort?: number;
    portName?: string;
    skipAuth?: boolean;
  },
): WsAccessLogContext {
  return {
    startTime: process.hrtime.bigint(),
    req,
    ...fields,
  };
}

function emitWsAccessLog(
  ctx: WsAccessLogContext,
  fields: {
    outcome: string;
    statusCode?: number;
    upstreamTarget?: string;
    upstreamError?: string;
  },
): void {
  if (ctx.logged) return;
  ctx.logged = true;

  const durationMs = Number(process.hrtime.bigint() - ctx.startTime) / 1e6;

  writeProxyAccessLog({
    type: 'ws_access',
    proxy: ctx.proxy,
    taskId: ctx.taskId,
    method: ctx.req.method,
    path: ctx.req.url,
    host: getHeaderValue(ctx.req.headers, 'host') || 'unknown',
    requestId: getHeaderValue(ctx.req.headers, 'x-request-id'),
    traceparent: getHeaderValue(ctx.req.headers, 'traceparent'),
    flyRequestId: getHeaderValue(ctx.req.headers, 'fly-request-id'),
    statusCode: fields.statusCode,
    upstreamTarget: fields.upstreamTarget,
    upstreamError: fields.upstreamError,
    durationMs: Math.round(durationMs),
    outcome: fields.outcome,
    portName: ctx.portName,
    targetPort: ctx.targetPort,
    skipAuth: ctx.skipAuth,
    routeKind: ctx.routeKind,
    effectiveForwardedHost: ctx.effectiveForwardedHost,
    originHost: ctx.originHost,
  });
}

const TASK_ID_REGEX = /^[0-9a-z]{13}$/;

export function extractPortNameFromHost(host: string): string | null {
  const dotIndex = host.indexOf('.');
  if (dotIndex === -1) {
    return null;
  }

  const subdomain = host.substring(0, dotIndex);
  const firstHyphen = subdomain.indexOf('-');

  if (firstHyphen >= 0) {
    const potentialTaskId = subdomain.substring(0, firstHyphen);

    if (TASK_ID_REGEX.test(potentialTaskId)) {
      const portSlug = subdomain.substring(firstHyphen + 1);

      if (portSlug) {
        return slugToPortKey(portSlug);
      }
    }
  }

  return null;
}

function parseCookies(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader) return {};
  return cookieHeader.split(';').reduce(
    (acc, cookie) => {
      const [name, ...valueParts] = cookie.trim().split('=');
      if (name) acc[name] = valueParts.join('=');
      return acc;
    },
    {} as Record<string, string>,
  );
}

function validateToken(token: string, publicKey: string): boolean {
  try {
    jwt.verify(token, publicKey, {
      algorithms: ['ES256'],
      clockTolerance: 60,
      issuer: ISSUER,
    });
    return true;
  } catch (error) {
    console.log(
      `[auth-proxy] Token validation failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

function filterAuthCookie(
  cookieHeader: string | undefined,
  cookieName: string,
): string {
  if (!cookieHeader) return '';
  return cookieHeader
    .split(';')
    .filter((c) => !c.trim().startsWith(`${cookieName}=`))
    .join('; ')
    .trim();
}

function hasAuthBypassCredential(params: {
  headers: http.IncomingHttpHeaders;
  authBypassHeaderName: string;
  authBypassHeaderValue?: string;
}): boolean {
  const { headers, authBypassHeaderName, authBypassHeaderValue } = params;
  if (!authBypassHeaderValue) {
    return false;
  }

  const headerVal = getHeaderValue(headers, authBypassHeaderName);
  const bypassCookies = parseCookies(headers.cookie);
  const cookieVal = bypassCookies[authBypassHeaderName];

  return (
    headerVal === authBypassHeaderValue || cookieVal === authBypassHeaderValue
  );
}

function send401(req: http.IncomingMessage, res: http.ServerResponse): void {
  const accept = req.headers.accept || '';
  const secFetchMode = req.headers['sec-fetch-mode'];
  const isNavigation =
    secFetchMode === 'navigate' ||
    secFetchMode === 'nested-navigate' ||
    (!secFetchMode && accept.includes('text/html'));

  if (isNavigation) {
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!DOCTYPE html><html><head><title>Authentication Required</title></head>' +
        '<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">' +
        '<div style="text-align:center;max-width:480px;padding:2rem">' +
        '<h1>Authentication Required</h1>' +
        `<p>Please access this preview through your ${PRODUCT_NAME} dashboard.</p>` +
        '</div></body></html>',
    );
  } else {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: 'Authentication required',
        code: 'AUTH_REQUIRED',
        message: `Please access this preview through your ${PRODUCT_NAME} dashboard.`,
      }),
    );
  }
}

export function startAuthProxy(config: {
  listenPort: number;
  targetPort: number;
  publicKey: string;
  taskId: string;
  cookieMaxAge?: number;
  skipAuth?: boolean;
  authBypassHeaderValue?: string;
  authBypassHeaderName?: string;
  authCookieName?: string;
}): Promise<http.Server> {
  const {
    listenPort,
    targetPort,
    publicKey,
    taskId,
    cookieMaxAge: _cookieMaxAge = 3600,
    skipAuth = false,
    authBypassHeaderValue,
    authBypassHeaderName = 'x-bypass-roomote-auth',
    authCookieName = DEFAULT_COOKIE_NAME,
  } = config;

  const decodedPublicKey = skipAuth
    ? ''
    : Buffer.from(publicKey, 'base64').toString('utf-8');

  const proxy = httpProxy.createProxyServer({
    target: `http://127.0.0.1:${targetPort}`,
    ws: true,
  });
  const accessLogs = new WeakMap<http.IncomingMessage, AccessLogContext>();
  const wsAccessLogs = new WeakMap<http.IncomingMessage, WsAccessLogContext>();

  proxy.on(
    'error',
    (
      err: Error,
      req: http.IncomingMessage,
      res: http.ServerResponse | Socket,
    ) => {
      captureWorkerException(err, {
        stage: 'authProxy.proxy.error',
        targetPort,
        taskId,
      });
      console.error('[auth-proxy] Proxy error:', err.message);

      const accessLog = accessLogs.get(req);
      if (accessLog) {
        accessLog.upstreamError = err.message;
        accessLog.outcome = 'upstream_error';
      }

      const wsAccessLog = wsAccessLogs.get(req);
      if (wsAccessLog) {
        emitWsAccessLog(wsAccessLog, {
          outcome: 'upstream_error',
          upstreamTarget: wsAccessLog.upstreamTarget,
          upstreamError: err.message,
        });
      }

      if (res && 'writeHead' in res) {
        (res as http.ServerResponse).writeHead(502, {
          'Content-Type': 'text/plain',
        });
        (res as http.ServerResponse).end('Bad Gateway - target not responding');
      }
    },
  );

  proxy.on('proxyRes', (proxyRes, req) => {
    const accessLog = accessLogs.get(req);
    if (!accessLog) return;

    accessLog.upstreamStatusCode = proxyRes.statusCode;
    accessLog.outcome = 'proxied';
  });

  proxy.on(
    'proxyReq',
    (proxyReq: http.ClientRequest, req: http.IncomingMessage) => {
      if (!skipAuth) {
        const filtered = filterAuthCookie(req.headers.cookie, authCookieName);
        const withoutBypass = filterAuthCookie(filtered, authBypassHeaderName);
        if (withoutBypass) {
          proxyReq.setHeader('cookie', withoutBypass);
        } else {
          proxyReq.removeHeader('cookie');
        }

        proxyReq.removeHeader(authBypassHeaderName);
      }

      const roomoteHost = req.headers['x-roomote-forwarded-host'] as
        | string
        | undefined;
      const roomoteProto = req.headers['x-roomote-forwarded-proto'] as
        | string
        | undefined;

      if (roomoteHost) {
        proxyReq.setHeader('x-forwarded-host', roomoteHost);
      }
      if (roomoteProto) {
        proxyReq.setHeader('x-forwarded-proto', roomoteProto);
      }

      proxyReq.removeHeader('x-roomote-forwarded-host');
      proxyReq.removeHeader('x-roomote-forwarded-proto');
    },
  );

  proxy.on(
    'proxyReqWs',
    (proxyReq: http.ClientRequest, req: http.IncomingMessage) => {
      const wsAccessLog = wsAccessLogs.get(req);
      if (!wsAccessLog) return;

      proxyReq.once('upgrade', () => {
        emitWsAccessLog(wsAccessLog, {
          outcome: 'proxied',
          statusCode: 101,
          upstreamTarget: wsAccessLog.upstreamTarget,
        });
      });

      proxyReq.once('response', (proxyRes) => {
        if (proxyRes.statusCode === 101) return;
        emitWsAccessLog(wsAccessLog, {
          outcome: 'upstream_rejected',
          statusCode: proxyRes.statusCode,
          upstreamTarget: wsAccessLog.upstreamTarget,
        });
      });
    },
  );

  const server = http.createServer((req, res) => {
    const accessLog = createHttpAccessLog(req, res, {
      proxy: 'auth-proxy',
      taskId,
      targetPort,
      skipAuth,
    });
    accessLogs.set(req, accessLog);

    if (skipAuth) {
      accessLog.outcome = 'proxied';
      proxy.web(req, res);
      return;
    }

    if (
      hasAuthBypassCredential({
        headers: req.headers,
        authBypassHeaderName,
        authBypassHeaderValue,
      })
    ) {
      accessLog.skipAuth = true;
      accessLog.outcome = 'proxied';
      proxy.web(req, res);
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[authCookieName];
    if (token && validateToken(token, decodedPublicKey)) {
      accessLog.outcome = 'proxied';
      proxy.web(req, res);
      return;
    }

    accessLog.outcome = 'auth_required';
    send401(req, res);
  });

  server.on('upgrade', (req, socket, head) => {
    const wsAccessLog = createWsAccessLog(req, {
      proxy: 'auth-proxy',
      taskId,
      targetPort,
      skipAuth,
    });

    if (skipAuth) {
      wsAccessLog.upstreamTarget = `http://127.0.0.1:${targetPort}`;
      wsAccessLogs.set(req, wsAccessLog);
      proxy.ws(req, socket, head);
      return;
    }

    if (
      hasAuthBypassCredential({
        headers: req.headers,
        authBypassHeaderName,
        authBypassHeaderValue,
      })
    ) {
      wsAccessLog.skipAuth = true;
      delete req.headers[authBypassHeaderName];
      const filteredCookie = filterAuthCookie(
        req.headers.cookie,
        authBypassHeaderName,
      );
      if (filteredCookie) {
        req.headers.cookie = filteredCookie;
      } else {
        delete req.headers.cookie;
      }
      wsAccessLog.upstreamTarget = `http://127.0.0.1:${targetPort}`;
      wsAccessLogs.set(req, wsAccessLog);
      proxy.ws(req, socket, head);
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[authCookieName];

    if (!token || !validateToken(token, decodedPublicKey)) {
      emitWsAccessLog(wsAccessLog, {
        outcome: 'auth_required',
        statusCode: 401,
      });
      socket.write('HTTP/1.1 401 Unauthorized\r\n');
      socket.write('Content-Type: text/plain\r\n\r\n');
      socket.write('Authentication required. Please refresh the page.');
      socket.destroy();
      return;
    }

    wsAccessLog.upstreamTarget = `http://127.0.0.1:${targetPort}`;
    wsAccessLogs.set(req, wsAccessLog);
    proxy.ws(req, socket, head);
  });

  return new Promise((resolve, reject) => {
    server.listen(listenPort, '0.0.0.0', () => {
      const mode = skipAuth ? 'passthrough' : 'validate-only';
      console.log(
        `[auth-proxy] Listening on :${listenPort} -> :${targetPort} (mode: ${mode}, taskId: ${taskId})`,
      );
      resolve(server);
    });
    server.on('error', reject);
  });
}

export function startMultiplexAuthProxy(config: {
  listenPort: number;
  portMapping: Record<string, number>;
  publicKey: string;
  taskId: string;
  cookieMaxAge?: number;
  unauthenticatedPorts?: Set<string>;
  subdomains?: Record<string, string>;
  wildcardPrefixPorts?: Set<string>;
  authCookieName?: string;
  authBypassPaths?: Record<string, string[]>;
  authBypassHeaderValue?: string;
  authBypassHeaderName?: string;
}): Promise<http.Server> {
  const {
    listenPort,
    portMapping,
    publicKey,
    taskId,
    cookieMaxAge: _cookieMaxAge = 3600,
    unauthenticatedPorts,
    subdomains,
    wildcardPrefixPorts,
    authCookieName = DEFAULT_COOKIE_NAME,
    authBypassPaths,
    authBypassHeaderValue,
    authBypassHeaderName = 'x-bypass-roomote-auth',
  } = config;

  const decodedPublicKey = Buffer.from(publicKey, 'base64').toString('utf-8');

  interface RequestMetadata {
    isWildcardRoute?: boolean;
    originalOrigin?: string;
    rewrittenHost?: string;
  }
  const reqMeta = new WeakMap<http.IncomingMessage, RequestMetadata>();
  const accessLogs = new WeakMap<http.IncomingMessage, AccessLogContext>();
  const wsAccessLogs = new WeakMap<http.IncomingMessage, WsAccessLogContext>();

  const proxy = httpProxy.createProxyServer({ ws: true });

  proxy.on(
    'error',
    (
      err: Error,
      req: http.IncomingMessage,
      res: http.ServerResponse | Socket,
    ) => {
      captureWorkerException(err, {
        stage: 'multiplexAuthProxy.proxy.error',
        taskId,
      });
      console.error('[multiplex-auth-proxy] Proxy error:', err.message);

      const accessLog = accessLogs.get(req);
      if (accessLog) {
        accessLog.upstreamError = err.message;
        accessLog.outcome = 'upstream_error';
      }

      const wsAccessLog = wsAccessLogs.get(req);
      if (wsAccessLog) {
        emitWsAccessLog(wsAccessLog, {
          outcome: 'upstream_error',
          upstreamTarget: wsAccessLog.upstreamTarget,
          upstreamError: err.message,
        });
      }

      if (
        'code' in err &&
        (err as NodeJS.ErrnoException).code === 'ECONNREFUSED'
      ) {
        const match = err.message.match(/:(\d+)$/);
        if (match) {
          const port = parseInt(match[1]!, 10);
          clearLoopbackCache(port);
        }
      }

      if (res && 'writeHead' in res) {
        (res as http.ServerResponse).writeHead(502, {
          'Content-Type': 'text/plain',
        });
        (res as http.ServerResponse).end('Bad Gateway - target not responding');
      }
    },
  );

  proxy.on(
    'proxyReq',
    (proxyReq: http.ClientRequest, req: http.IncomingMessage) => {
      const meta = reqMeta.get(req);
      let filtered = req.headers.cookie;
      if (!meta?.isWildcardRoute) {
        filtered = filterAuthCookie(filtered, authCookieName);
      }

      filtered = filterAuthCookie(filtered, authBypassHeaderName);
      if (filtered) {
        proxyReq.setHeader('cookie', filtered);
      } else {
        proxyReq.removeHeader('cookie');
      }

      const roomoteHost = req.headers['x-roomote-forwarded-host'] as
        | string
        | undefined;
      const roomotePublicHost = req.headers['x-roomote-public-host'] as
        | string
        | undefined;
      const roomoteProto = req.headers['x-roomote-forwarded-proto'] as
        | string
        | undefined;

      const forwardedHost = roomotePublicHost || roomoteHost;
      if (forwardedHost) {
        if (!req.headers['x-roomote-subdomain-rewritten']) {
          proxyReq.setHeader('x-forwarded-host', forwardedHost);
        }
      }
      if (roomoteProto) {
        proxyReq.setHeader('x-forwarded-proto', roomoteProto);
      }

      proxyReq.removeHeader(authBypassHeaderName);

      if (!meta?.isWildcardRoute) {
        proxyReq.removeHeader('x-roomote-forwarded-host');
        proxyReq.removeHeader('x-roomote-forwarded-proto');
      }
      proxyReq.removeHeader('x-roomote-public-host');
      proxyReq.removeHeader('x-roomote-subdomain-rewritten');
    },
  );

  proxy.on(
    'proxyReqWs',
    (proxyReq: http.ClientRequest, req: http.IncomingMessage) => {
      const wsAccessLog = wsAccessLogs.get(req);
      if (!wsAccessLog) return;

      proxyReq.once('upgrade', () => {
        emitWsAccessLog(wsAccessLog, {
          outcome: 'proxied',
          statusCode: 101,
          upstreamTarget: wsAccessLog.upstreamTarget,
        });
      });
    },
  );

  proxy.on(
    'proxyRes',
    (proxyRes: http.IncomingMessage, req: http.IncomingMessage) => {
      const accessLog = accessLogs.get(req);
      if (accessLog) {
        accessLog.upstreamStatusCode = proxyRes.statusCode;
        accessLog.outcome = 'proxied';
      }

      const meta = reqMeta.get(req);
      const originalOrigin = meta?.originalOrigin;
      const rewrittenHost = meta?.rewrittenHost;
      if (!originalOrigin || !rewrittenHost) return;

      const location = proxyRes.headers['location'];
      if (typeof location === 'string' && location.includes(rewrittenHost)) {
        const newLocation = location.replace(
          new RegExp(
            `https?://${rewrittenHost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
          ),
          originalOrigin,
        );
        proxyRes.headers['location'] = newLocation;
        console.log(
          `[multiplex-auth-proxy] Rewrote Location: ${location} -> ${newLocation}`,
        );
      }
    },
  );

  function resolveTargetPort(req: http.IncomingMessage): {
    port: number;
    portName: string;
    skipAuth: boolean;
    isWildcardRoute: boolean;
  } | null {
    const forwardedHost = req.headers['x-roomote-forwarded-host'] as
      | string
      | undefined;

    if (!forwardedHost) {
      console.warn(
        '[multiplex-auth-proxy] Missing x-roomote-forwarded-host header',
      );

      return null;
    }

    const portName = extractPortNameFromHost(forwardedHost);

    if (!portName) {
      console.warn(
        `[multiplex-auth-proxy] Could not extract port name from host: ${forwardedHost}`,
      );

      return null;
    }

    let resolvedPortName = portName;
    let targetPort = portMapping[portName];

    if (targetPort === undefined && wildcardPrefixPorts) {
      for (const wcPort of wildcardPrefixPorts) {
        if (portName.endsWith(`_${wcPort}`) || portName === wcPort) {
          targetPort = portMapping[wcPort];

          if (targetPort !== undefined) {
            resolvedPortName = wcPort;
            break;
          }
        }
      }
    }

    if (targetPort === undefined) {
      console.warn(
        `[multiplex-auth-proxy] Unknown port name: ${portName} (available: ${Object.keys(portMapping).join(', ')})`,
      );

      return null;
    }

    const skipAuth = unauthenticatedPorts?.has(resolvedPortName) ?? false;
    const isWildcardRoute = resolvedPortName !== portName;

    return {
      port: targetPort,
      portName: resolvedPortName,
      skipAuth,
      isWildcardRoute,
    };
  }

  const server = http.createServer((req, res) => {
    const accessLog = createHttpAccessLog(req, res, {
      proxy: 'multiplex-auth-proxy',
      taskId,
    });

    accessLogs.set(req, accessLog);

    const target = resolveTargetPort(req);

    if (!target) {
      accessLog.outcome = 'route_not_found';
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request: Could not determine target port');
      return;
    }

    accessLog.targetPort = target.port;
    accessLog.portName = target.portName;
    accessLog.skipAuth = target.skipAuth;

    if (!target.skipAuth && authBypassPaths) {
      const bypassPaths = authBypassPaths[target.portName];

      if (bypassPaths && req.url) {
        const pathname = new URL(req.url, 'http://localhost').pathname;

        if (bypassPaths.some((prefix) => pathname.startsWith(prefix))) {
          target.skipAuth = true;
          accessLog.skipAuth = true;
        }
      }
    }

    if (!target.skipAuth && authBypassHeaderValue) {
      const headerVal = req.headers[authBypassHeaderName];
      const bypassCookies = parseCookies(req.headers.cookie);
      const cookieVal = bypassCookies[authBypassHeaderName];

      if (
        headerVal === authBypassHeaderValue ||
        cookieVal === authBypassHeaderValue
      ) {
        target.skipAuth = true;
        accessLog.skipAuth = true;
      }
    }

    if (!target.skipAuth) {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[authCookieName];

      if (!token || !validateToken(token, decodedPublicKey)) {
        accessLog.outcome = 'auth_required';
        send401(req, res);
        return;
      }
    }

    if (target.isWildcardRoute) {
      const meta = reqMeta.get(req) ?? {};
      meta.isWildcardRoute = true;
      reqMeta.set(req, meta);
    }

    if (subdomains) {
      const subdomain = subdomains[target.portName];

      if (subdomain) {
        const roomoteHost = req.headers['x-roomote-forwarded-host'] as string;

        const roomoteProto =
          (req.headers['x-roomote-forwarded-proto'] as string) || 'https';

        const rewrittenHost = `${subdomain}.localhost:${target.port}`;

        console.log(
          `[multiplex-auth-proxy] Rewriting Host for ${target.portName}: ${req.headers.host} -> ${rewrittenHost}`,
        );

        const meta = reqMeta.get(req) ?? {};
        meta.originalOrigin = `${roomoteProto}://${roomoteHost}`;
        meta.rewrittenHost = rewrittenHost;
        reqMeta.set(req, meta);
        req.headers.host = rewrittenHost;
        req.headers['x-forwarded-host'] = rewrittenHost;

        if (req.headers.origin) {
          req.headers.origin = `${roomoteProto}://${rewrittenHost}`;
        }

        req.headers['x-roomote-subdomain-rewritten'] = '1';
      }
    }

    resolveLoopback(target.port)
      .then((addr) => {
        accessLog.upstreamTarget = `http://${addr}:${target.port}`;
        accessLog.outcome = 'proxied';
        proxy.web(req, res, { target: accessLog.upstreamTarget });
      })
      .catch((err) => {
        captureWorkerException(err, {
          portName: target.portName,
          stage: 'multiplexAuthProxy.resolveLoopback.http',
          targetPort: target.port,
          taskId,
        });

        console.error(
          '[multiplex-auth-proxy] Loopback resolve error:',
          err.message,
        );

        accessLog.upstreamError =
          err instanceof Error ? err.message : String(err);
        accessLog.outcome = 'loopback_resolve_error';
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Bad Gateway');
      });
  });

  server.on('upgrade', (req, socket, head) => {
    const wsAccessLog = createWsAccessLog(req, {
      proxy: 'multiplex-auth-proxy',
      taskId,
    });

    const target = resolveTargetPort(req);

    if (!target) {
      emitWsAccessLog(wsAccessLog, {
        outcome: 'route_not_found',
        statusCode: 400,
      });

      socket.write('HTTP/1.1 400 Bad Request\r\n');
      socket.write('Content-Type: text/plain\r\n\r\n');
      socket.write('Could not determine target port');
      socket.destroy();

      return;
    }

    wsAccessLog.targetPort = target.port;
    wsAccessLog.portName = target.portName;
    wsAccessLog.skipAuth = target.skipAuth;
    wsAccessLog.routeKind = target.isWildcardRoute ? 'wildcard' : 'direct';

    if (!target.skipAuth && authBypassPaths) {
      const bypassPaths = authBypassPaths[target.portName];

      if (bypassPaths && req.url) {
        const pathname = new URL(req.url, 'http://localhost').pathname;

        if (bypassPaths.some((prefix) => pathname.startsWith(prefix))) {
          target.skipAuth = true;
          wsAccessLog.skipAuth = true;
        }
      }
    }

    if (!target.skipAuth && authBypassHeaderValue) {
      const headerVal = req.headers[authBypassHeaderName];
      const bypassCookies = parseCookies(req.headers.cookie);
      const cookieVal = bypassCookies[authBypassHeaderName];

      if (
        headerVal === authBypassHeaderValue ||
        cookieVal === authBypassHeaderValue
      ) {
        target.skipAuth = true;
        wsAccessLog.skipAuth = true;
      }
    }

    if (!target.skipAuth) {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[authCookieName];

      if (!token || !validateToken(token, decodedPublicKey)) {
        emitWsAccessLog(wsAccessLog, {
          outcome: 'auth_required',
          statusCode: 401,
        });

        socket.write('HTTP/1.1 401 Unauthorized\r\n');
        socket.write('Content-Type: text/plain\r\n\r\n');
        socket.write('Authentication required. Please refresh the page.');
        socket.destroy();

        return;
      }
    }

    delete req.headers[authBypassHeaderName];
    let filteredWsCookie = req.headers.cookie;

    if (!target.isWildcardRoute) {
      filteredWsCookie = filterAuthCookie(filteredWsCookie, authCookieName);
    }

    filteredWsCookie = filterAuthCookie(filteredWsCookie, authBypassHeaderName);

    if (filteredWsCookie) {
      req.headers.cookie = filteredWsCookie;
    } else {
      delete req.headers.cookie;
    }

    const roomoteWsHost = req.headers['x-roomote-forwarded-host'] as
      | string
      | undefined;

    const roomoteWsPublicHost = req.headers['x-roomote-public-host'] as
      | string
      | undefined;

    const forwardedWsHost = roomoteWsPublicHost || roomoteWsHost;

    if (forwardedWsHost) {
      req.headers['x-forwarded-host'] = forwardedWsHost;
      wsAccessLog.effectiveForwardedHost = forwardedWsHost;
    } else {
      wsAccessLog.effectiveForwardedHost = undefined;
    }

    const wsSubdomain = subdomains?.[target.portName];

    if (!target.isWildcardRoute && !wsSubdomain && forwardedWsHost) {
      req.headers.host = forwardedWsHost;
    }

    if (!target.isWildcardRoute) {
      delete req.headers['x-roomote-forwarded-host'];
      delete req.headers['x-roomote-forwarded-proto'];
    }

    delete req.headers['x-roomote-public-host'];

    if (subdomains) {
      const subdomain = subdomains[target.portName];

      if (subdomain) {
        wsAccessLog.routeKind = 'subdomain_rewrite';

        const roomoteProto =
          (req.headers['x-roomote-forwarded-proto'] as string) || 'https';

        const rewrittenHost = `${subdomain}.localhost:${target.port}`;

        console.log(
          `[multiplex-auth-proxy] Rewriting WS Host for ${target.portName}: ${rewrittenHost}`,
        );

        req.headers.host = rewrittenHost;
        req.headers['x-forwarded-host'] = rewrittenHost;

        if (req.headers.origin) {
          req.headers.origin = `${roomoteProto}://${rewrittenHost}`;
        }

        wsAccessLog.effectiveForwardedHost = rewrittenHost;
      }
    }

    wsAccessLog.originHost = getOriginHost(req.headers.origin);

    resolveLoopback(target.port)
      .then((addr) => {
        wsAccessLog.upstreamTarget = `http://${addr}:${target.port}`;
        wsAccessLogs.set(req, wsAccessLog);
        proxy.ws(req, socket, head, { target: wsAccessLog.upstreamTarget });
      })
      .catch((err) => {
        captureWorkerException(err, {
          portName: target.portName,
          stage: 'multiplexAuthProxy.resolveLoopback.ws',
          targetPort: target.port,
          taskId,
        });

        console.error(
          '[multiplex-auth-proxy] WebSocket loopback resolve error:',
          err.message,
        );

        emitWsAccessLog(wsAccessLog, {
          outcome: 'loopback_resolve_error',
          upstreamError: err instanceof Error ? err.message : String(err),
        });

        socket.destroy();
      });
  });

  return new Promise((resolve, reject) => {
    server.listen(listenPort, '0.0.0.0', () => {
      const portNames = Object.keys(portMapping).join(', ');

      const subdomainInfo = subdomains
        ? `, subdomains: ${JSON.stringify(subdomains)}`
        : '';

      console.log(
        `[multiplex-auth-proxy] Listening on :${listenPort} (ports: ${portNames}${subdomainInfo}, taskId: ${taskId})`,
      );

      resolve(server);
    });

    server.on('error', reject);
  });
}
