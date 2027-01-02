import {
  abortActiveFastAgentTurns,
  beginFastAgentTurnDrain,
  type FastAgentProcessShutdownError,
  waitForActiveFastAgentTurnsToSettle,
} from './fast-agent-turn-lock';

export const DEFAULT_FAST_AGENT_SHUTDOWN_DRAIN_MS = 20_000;

export function resolveFastAgentShutdownDrainMs(
  keys: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): number {
  for (const key of keys) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : DEFAULT_FAST_AGENT_SHUTDOWN_DRAIN_MS;
  }
  return DEFAULT_FAST_AGENT_SHUTDOWN_DRAIN_MS;
}

export type FastAgentShutdownDrainDeps = {
  beginDrain?: typeof beginFastAgentTurnDrain;
  waitForTurns?: typeof waitForActiveFastAgentTurnsToSettle;
  abortTurns?: typeof abortActiveFastAgentTurns;
};

export async function drainAndAbortFastAgentTurns(
  params: {
    reason: FastAgentProcessShutdownError;
    drainMs: number;
    service: string;
    onDrainStarted?: () => void;
    logWarn?: (message: string) => void;
  },
  deps: FastAgentShutdownDrainDeps = {},
): Promise<number> {
  const {
    beginDrain = beginFastAgentTurnDrain,
    waitForTurns = waitForActiveFastAgentTurnsToSettle,
    abortTurns = abortActiveFastAgentTurns,
  } = deps;
  const logWarn =
    params.logWarn ?? ((message: string) => console.warn(message));

  beginDrain(params.reason);
  params.onDrainStarted?.();
  const remaining = await waitForTurns(params.drainMs);
  if (remaining > 0) {
    logWarn(
      `[${params.service}] Aborting ${remaining} Fast turn(s) still active after the ${params.drainMs}ms shutdown drain.`,
    );
  }
  return abortTurns(params.reason);
}
