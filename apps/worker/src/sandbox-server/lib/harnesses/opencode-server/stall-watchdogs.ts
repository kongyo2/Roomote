export const DEFAULT_OPENCODE_TURN_STALL_TIMEOUT_MS = 15 * 60_000;

export interface PendingSteerPickup {
  text: string;
  images?: string[];
  userId?: string;
  userName?: string;
  userImageUrl?: string;
}

export function formatOpenCodeTurnStallErrorText(
  stallTimeoutMs: number,
): string {
  const minutes = Math.max(1, Math.round(stallTimeoutMs / 60_000));

  return `The session stopped responding mid-turn: no activity arrived from the model for about ${minutes} minute${
    minutes === 1 ? '' : 's'
  }, so the stalled turn was aborted. This is usually a transient provider stall and is safe to retry.`;
}

type TurnStallVerificationResult =
  | 'no_running_tool'
  | 'running_tool'
  | 'unverified';

interface OpenCodeStallWatchdogsLogger {
  warn: (message: string) => void;
  error: (message: string) => void;
}

interface OpenCodeStallWatchdogsOptions {
  turnStallTimeoutMs: number;
  logger: OpenCodeStallWatchdogsLogger;
  isDisposed: () => boolean;
  isInFlight: () => boolean;
  getSessionId: () => string | undefined;
  hasDeferringActivity: () => boolean;
  verifyNoRunningTool: (
    sessionId: string,
  ) => Promise<TurnStallVerificationResult>;
  onTurnStalled: (
    sessionId: string,
    pendingSteers: PendingSteerPickup[],
  ) => Promise<void>;
}

export class OpenCodeStallWatchdogs {
  private readonly turnStallTimeoutMs: number;
  private readonly logger: OpenCodeStallWatchdogsLogger;
  private readonly isDisposed: () => boolean;
  private readonly isInFlight: () => boolean;
  private readonly getSessionId: () => string | undefined;
  private readonly hasDeferringActivity: () => boolean;
  private readonly verifyNoRunningTool: (
    sessionId: string,
  ) => Promise<TurnStallVerificationResult>;
  private readonly onTurnStalled: (
    sessionId: string,
    pendingSteers: PendingSteerPickup[],
  ) => Promise<void>;

  private pendingSteerPickups: PendingSteerPickup[] = [];
  private turnStallTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTurnEventAtMs = 0;

  constructor(options: OpenCodeStallWatchdogsOptions) {
    this.turnStallTimeoutMs = options.turnStallTimeoutMs;
    this.logger = options.logger;
    this.isDisposed = options.isDisposed;
    this.isInFlight = options.isInFlight;
    this.getSessionId = options.getSessionId;
    this.hasDeferringActivity = options.hasDeferringActivity;
    this.verifyNoRunningTool = options.verifyNoRunningTool;
    this.onTurnStalled = options.onTurnStalled;
  }

  get turnStallTimeoutMsValue(): number {
    return this.turnStallTimeoutMs;
  }

  trackNativeSteer(steer: PendingSteerPickup): void {
    this.pendingSteerPickups.push(steer);
  }

  clearPendingNativeSteers(): void {
    if (this.pendingSteerPickups.length > 0) {
      this.pendingSteerPickups = [];
    }
  }

  noteActivity(): void {
    this.lastTurnEventAtMs = Date.now();
  }

  noteProgress(): void {
    this.noteActivity();
    this.clearPendingNativeSteers();
  }

  armTurnStall(): void {
    this.noteActivity();
    this.scheduleTurnStallCheck(this.turnStallTimeoutMs);
  }

  ensureTurnStallArmed(): void {
    if (!this.turnStallTimer) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs);
    }
  }

  clearTurnStall(): void {
    if (this.turnStallTimer) {
      clearTimeout(this.turnStallTimer);
      this.turnStallTimer = null;
    }
  }

  clearAll(): void {
    this.clearPendingNativeSteers();
    this.clearTurnStall();
  }

  private scheduleTurnStallCheck(delayMs: number): void {
    this.clearTurnStall();
    const timer = setTimeout(() => {
      void this.handleTurnStallCheck().catch((error: unknown) => {
        this.logger.error(
          `OpenCode turn stall check failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }, delayMs);
    timer.unref?.();
    this.turnStallTimer = timer;
  }

  private async handleTurnStallCheck(): Promise<void> {
    this.turnStallTimer = null;
    const sessionId = this.getSessionId();

    if (this.isDisposed() || !this.isInFlight() || !sessionId) {
      return;
    }

    const idleMs = Date.now() - this.lastTurnEventAtMs;

    if (idleMs < this.turnStallTimeoutMs) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs - idleMs);
      return;
    }

    if (this.hasDeferringActivity()) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs);
      return;
    }

    let verifiedNoRunningTool = false;

    try {
      const verification = await this.verifyNoRunningTool(sessionId);
      verifiedNoRunningTool = verification === 'no_running_tool';
    } catch (error) {
      this.logger.warn(
        `Could not verify OpenCode session ${sessionId} before recovering a stalled turn; leaving it running: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (this.isDisposed() || !this.isInFlight() || this.turnStallTimer) {
      return;
    }

    if (!verifiedNoRunningTool) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs);
      return;
    }

    if (this.hasDeferringActivity()) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs);
      return;
    }

    const idleAfterVerifyMs = Date.now() - this.lastTurnEventAtMs;

    if (idleAfterVerifyMs < this.turnStallTimeoutMs) {
      this.scheduleTurnStallCheck(this.turnStallTimeoutMs - idleAfterVerifyMs);
      return;
    }

    const pendingSteers = this.pendingSteerPickups;
    this.pendingSteerPickups = [];
    await this.onTurnStalled(sessionId, pendingSteers);
  }
}
