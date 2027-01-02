import zlib from 'node:zlib';
import type http from 'node:http';

import { HIDE_PREVIEW_WIDGET_COOKIE } from '@roomote/types';

const SCRIPT_TAG = '<script src="/rooproxy/inject.js"></script>';

export function shouldInjectScript(proxyRes: http.IncomingMessage): boolean {
  const contentType = proxyRes.headers['content-type'] || '';
  return contentType.includes('text/html');
}

export function shouldHideInjectedWidget(
  req: Pick<http.IncomingMessage, 'headers'>,
): boolean {
  const cookieHeader = req.headers.cookie;
  const cookieHeaders = Array.isArray(cookieHeader)
    ? cookieHeader
    : cookieHeader
      ? [cookieHeader]
      : [];

  return cookieHeaders.some((value) =>
    value
      .split(';')
      .map((cookie: string) => cookie.trim())
      .some((cookie: string) =>
        cookie.startsWith(`${HIDE_PREVIEW_WIDGET_COOKIE}=`),
      ),
  );
}

export function injectScriptTag(html: string): string {
  if (html.includes('/rooproxy/inject.js')) {
    return html;
  }

  if (html.includes('</head>')) {
    return html.replace('</head>', SCRIPT_TAG + '</head>');
  }

  if (html.includes('</body>')) {
    return html.replace('</body>', SCRIPT_TAG + '</body>');
  }

  return html + SCRIPT_TAG;
}

export function injectScriptIntoResponse(
  proxyRes: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const encoding = proxyRes.headers['content-encoding'];

  delete proxyRes.headers['content-length'];

  let readable: NodeJS.ReadableStream = proxyRes;
  let writable: NodeJS.WritableStream = res;

  if (encoding === 'gzip') {
    readable = proxyRes.pipe(zlib.createGunzip());
    const gzip = zlib.createGzip();
    gzip.pipe(res);
    writable = gzip;
  } else if (encoding === 'br') {
    readable = proxyRes.pipe(zlib.createBrotliDecompress());
    const br = zlib.createBrotliCompress();
    br.pipe(res);
    writable = br;
  } else if (encoding === 'deflate') {
    readable = proxyRes.pipe(zlib.createInflate());
    const deflate = zlib.createDeflate();
    deflate.pipe(res);
    writable = deflate;
  }

  const chunks: Buffer[] = [];
  readable.on('data', (chunk: Buffer | string) =>
    chunks.push(Buffer.from(chunk)),
  );
  readable.on('end', () => {
    if (!res.headersSent) {
      res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
    }
    const html = Buffer.concat(chunks).toString('utf-8');
    const injected = injectScriptTag(html);
    writable.end(injected);
  });
  readable.on('error', (error) => {
    if (!res.headersSent) {
      res.writeHead(502);
    }
    if (!res.writableEnded) {
      res.end('Bad Gateway');
    }
    const readableWithDestroy = readable as NodeJS.ReadableStream & {
      destroy?: (err?: Error) => void;
    };
    readableWithDestroy.destroy?.(error instanceof Error ? error : undefined);
  });
}

export function passthroughResponse(
  proxyRes: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
  proxyRes.pipe(res);
}
