import { createApiApp } from '../server';
import { findRoutePolicyRule, ROUTE_POLICY_RULES } from '../route-policies';

const INFRASTRUCTURE_MIDDLEWARE_PATHS = new Set(['/*', '/api/*']);

type RegisteredRoute = {
  method: string;
  path: string;
};

function listRegisteredRoutes(): RegisteredRoute[] {
  const app = createApiApp();

  return app.routes.map((route) => ({
    method: route.method,
    path: route.path,
  }));
}

function policyLookupPath(path: string): string {
  if (path.endsWith('/*')) {
    return path.slice(0, -'/*'.length) || '/';
  }

  return path;
}

describe('route policy inventory', () => {
  it('declares a policy for every registered route', () => {
    const routes = listRegisteredRoutes();

    expect(routes.length).toBeGreaterThan(50);

    const unclassified = routes.filter((route) => {
      if (INFRASTRUCTURE_MIDDLEWARE_PATHS.has(route.path)) {
        return false;
      }

      return !findRoutePolicyRule(policyLookupPath(route.path));
    });

    expect(
      unclassified,
      'Every registered route must be covered by a rule in apps/api/src/route-policies.ts. ' +
        'Unclassified routes are rejected at runtime (default-deny), so declare a policy ' +
        `for: ${JSON.stringify(unclassified)}`,
    ).toEqual([]);
  });

  it('has no dead or fully shadowed policy rules', () => {
    const routes = listRegisteredRoutes();

    const unusedRules = ROUTE_POLICY_RULES.filter(
      (rule) =>
        !routes.some(
          (route) => findRoutePolicyRule(policyLookupPath(route.path)) === rule,
        ),
    ).map((rule) => rule.name);

    expect(
      unusedRules,
      'Every policy rule must be the first match for at least one registered route; ' +
        `remove or reorder dead rules: ${JSON.stringify(unusedRules)}`,
    ).toEqual([]);
  });

  it('keeps the infrastructure exemption list wildcard-only', () => {
    for (const path of INFRASTRUCTURE_MIDDLEWARE_PATHS) {
      expect(path.endsWith('/*') || path === '*').toBe(true);
    }
  });
});
