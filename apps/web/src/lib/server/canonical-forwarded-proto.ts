export function withCanonicalForwardedProto(
  request: Request,
  roomoteAppUrl: string,
): Request {
  let canonical: URL;

  try {
    canonical = new URL(roomoteAppUrl);
  } catch {
    return request;
  }

  const forwardedHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim();
  const host = forwardedHost || request.headers.get('host');

  if (!host || host.toLowerCase() !== canonical.host.toLowerCase()) {
    return request;
  }

  const proto = canonical.protocol.replace(/:$/, '');

  if (request.headers.get('x-forwarded-proto') === proto) {
    return request;
  }

  const headers = new Headers(request.headers);
  headers.set('x-forwarded-proto', proto);

  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers,
    redirect: request.redirect,
    signal: request.signal,
  };

  if (request.body && request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }

  return new Request(request.url, init);
}
