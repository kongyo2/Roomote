import type { Redis } from '@roomote/redis';

import { resolveDiscordGatewayConfig } from './config';
import { DiscordGatewayService } from './service';

export type DiscordGatewaySupervisor = {
  stop: () => Promise<void>;
};

export function startDiscordGatewaySupervisor(
  redis: Redis,
  env: NodeJS.ProcessEnv = process.env,
  options: {
    onFatal?: (error: unknown) => void;
  } = {},
): DiscordGatewaySupervisor {
  const service = new DiscordGatewayService(
    redis,
    resolveDiscordGatewayConfig(env),
  );
  const runPromise = service.run().catch((error) => {
    console.error(
      `[discord-gateway] supervisor stopped unexpectedly: ${error instanceof Error ? error.message : String(error)}`,
    );
    void service.status
      .update({
        phase: 'error',
        ready: false,
        connected: false,
        lastError: `Discord gateway supervisor stopped: ${error instanceof Error ? error.message : String(error)}`,
      })
      .catch(() => undefined);
    options.onFatal?.(error);
  });

  return {
    async stop() {
      await service.stop();
      await runPromise;
    },
  };
}
