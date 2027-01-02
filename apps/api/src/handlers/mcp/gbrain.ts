import {
  isBrainEmbeddingAvailable,
  resolveBrainConnection,
} from '@roomote/sdk/server';

import { createMcpProxy, McpProxyError } from './proxy-utils';

export const GBRAIN_READ_TOOL_NAMES = [
  'query',
  'search',
  'entity',
  'synthesize',
  'list_pages',
  'get_page',
] as const;

export function createGbrainMcpProxy(options?: { allowAuthTokens?: boolean }) {
  return createMcpProxy({
    name: 'Brain',
    allowAuthTokens: options?.allowAuthTokens,
    allowedToolNames: GBRAIN_READ_TOOL_NAMES,
    resolveCredentials: async () => {
      const [connection, embeddingAvailable] = await Promise.all([
        resolveBrainConnection('agent'),
        isBrainEmbeddingAvailable(),
      ]);

      if (!connection || !embeddingAvailable) {
        throw new McpProxyError(
          404,
          'The Brain is not configured on this deployment',
        );
      }

      return {
        authHeader: connection.token,
        upstream: `${connection.baseUrl.replace(/\/$/, '')}/mcp`,
      };
    },
  });
}
