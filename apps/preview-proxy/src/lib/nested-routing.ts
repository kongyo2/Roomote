import { parseHostNested } from './url-parser';
import {
  resolveRequest,
  type ResolvedRequest,
  type ResolverIdentifier,
} from '../services/resolver';
import { logger, escapeForLog } from './logger';

export async function tryNestedFallback(
  host: string,
  logContext?: string,
): Promise<ResolvedRequest | null> {
  const nested = parseHostNested(host);
  if (!nested.isValid) return null;

  const outerIdentifier: ResolverIdentifier = {
    taskId: nested.outerTaskId!,
  };

  const outerResolution = await resolveRequest(
    outerIdentifier,
    nested.outerPortName,
  );

  if (outerResolution.status === 'active' && outerResolution.wildcardPrefix) {
    const prefix = logContext ? `${logContext}: ` : '';
    logger.info(
      {
        host: escapeForLog(host),
        outerPortName: escapeForLog(nested.outerPortName),
        innerPrefix: escapeForLog(nested.innerPrefix),
      },
      `${prefix}Nested URL: routing to outer sandbox via wildcard port`,
    );
    return outerResolution;
  }

  return null;
}
