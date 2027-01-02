import httpProxy from 'http-proxy';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Socket } from 'net';
import { logger, escapeForLog } from './logger';

export function createProxy(): httpProxy {
  const proxy = httpProxy.createProxyServer({
    ws: true,
    changeOrigin: true,
    xfwd: false,
    secure: process.env.NODE_ENV === 'production',
    selfHandleResponse: true,
  });

  proxy.on('proxyReqWs', (proxyReq, req, socket) => {
    const xfp = proxyReq.getHeader('x-forwarded-proto');
    if (typeof xfp === 'string' && xfp.includes(',ws')) {
      proxyReq.setHeader('x-forwarded-proto', xfp.replace(',ws', ''));
    }

    proxyReq.on('response', (proxyRes) => {
      if (proxyRes.statusCode !== 101) {
        logger.warn(
          {
            statusCode: proxyRes.statusCode,
            host: escapeForLog(req.headers.host || 'unknown'),
          },
          'WebSocket upgrade failed',
        );
        const sock = socket as Socket;
        if (!sock.destroyed) {
          sock.write(
            `HTTP/1.1 ${proxyRes.statusCode} ${proxyRes.statusMessage || 'Upgrade Failed'}\r\n\r\n`,
          );
          sock.destroy();
        }
      }
    });
  });

  return proxy;
}

const PORT_AUTH_COOKIE = '_port_auth';

export function splitUpstreamAuth(target: string): {
  target: string;
  authCookie?: string;
} {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { target };
  }
  const token = url.searchParams.get('_token');
  if (!token && !url.search) return { target };
  const pathname = url.pathname === '/' ? '' : url.pathname;
  return {
    target: `${url.origin}${pathname}`,
    ...(token ? { authCookie: `${PORT_AUTH_COOKIE}=${token}` } : {}),
  };
}

function upstreamHeaders(
  req: IncomingMessage,
  authCookie: string | undefined,
): Record<string, string> | undefined {
  if (!authCookie) return undefined;
  return {
    cookie: [req.headers.cookie, authCookie].filter(Boolean).join('; '),
  };
}

export function proxyRequest(
  proxy: httpProxy,
  req: IncomingMessage,
  res: ServerResponse,
  rawTarget: string,
  onError?: (err: Error) => void,
): void {
  const { target, authCookie } = splitUpstreamAuth(rawTarget);
  const headers = upstreamHeaders(req, authCookie);
  proxy.web(req, res, { target, ...(headers ? { headers } : {}) }, (err) => {
    if (err) {
      logger.error(
        { err, target: escapeForLog(target) },
        'Proxy request error',
      );
      onError?.(err);
    }
  });
}

export function proxyWebSocket(
  proxy: httpProxy,
  req: IncomingMessage,
  socket: Socket,
  head: Buffer,
  rawTarget: string,
): void {
  const { target, authCookie } = splitUpstreamAuth(rawTarget);
  const headers = upstreamHeaders(req, authCookie);

  socket.on('error', (err) => {
    logger.error(
      { err, target: escapeForLog(target) },
      'WebSocket socket error',
    );
  });

  proxy.ws(req, socket, head, { target, ...(headers ? { headers } : {}) });
}
