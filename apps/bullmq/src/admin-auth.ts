import { basicAuth } from 'hono/basic-auth';
import type { MiddlewareHandler } from 'hono';

type AdminDashboardAuth =
  | { mode: 'basic-auth'; username: string; password: string }
  | { mode: 'unavailable' };

export const ADMIN_DASHBOARD_USERNAME = 'admin';

const PUBLIC_ADMIN_DASHBOARD_PATHS = new Set(['/admin/health']);

export function isPublicAdminDashboardPath(path: string): boolean {
  return PUBLIC_ADMIN_DASHBOARD_PATHS.has(path);
}

export function resolveAdminDashboardAuth(
  password: string | undefined,
): AdminDashboardAuth {
  if (password) {
    return {
      mode: 'basic-auth',
      username: ADMIN_DASHBOARD_USERNAME,
      password,
    };
  }

  return { mode: 'unavailable' };
}

export function createAdminDashboardMiddleware(
  auth: AdminDashboardAuth,
): MiddlewareHandler {
  const requireAuth =
    auth.mode === 'basic-auth'
      ? basicAuth({ username: auth.username, password: auth.password })
      : null;

  return async (c, next) => {
    if (isPublicAdminDashboardPath(c.req.path)) {
      return next();
    }

    if (requireAuth) {
      return requireAuth(c, next);
    }

    return c.json({ error: 'dashboard_password_not_configured' }, 503);
  };
}
