const DEFAULT_REFRESH_INTERVAL_MS = 60_000;

type DiscordAutoStartChannelResolver = () => Promise<string[]>;

export class DiscordAutoStartChannelTracker {
  private channelIds = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly options: {
      refreshIntervalMs?: number;
      onError?: (error: unknown) => void;
      resolveChannelIds?: DiscordAutoStartChannelResolver;
    } = {},
  ) {}

  start(): void {
    if (this.timer) {
      return;
    }
    void this.refresh();
    this.timer = setInterval(
      () => void this.refresh(),
      this.options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS,
    );
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isAutoStartChannel(channelId: string): boolean {
    return this.channelIds.has(channelId);
  }

  async refresh(): Promise<void> {
    if (this.refreshing) {
      return this.refreshing;
    }

    this.refreshing = (async () => {
      try {
        const resolver =
          this.options.resolveChannelIds ?? (await this.loadDatabaseResolver());
        if (!resolver) {
          return;
        }
        this.channelIds = new Set(await resolver());
      } catch (error) {
        this.options.onError?.(error);
      } finally {
        this.refreshing = null;
      }
    })();

    return this.refreshing;
  }

  private async loadDatabaseResolver(): Promise<DiscordAutoStartChannelResolver | null> {
    const dbServer = (await import('@roomote/db/server')) as unknown as {
      getDiscordAutoStartChannelIds?: DiscordAutoStartChannelResolver;
    };
    return dbServer.getDiscordAutoStartChannelIds ?? null;
  }
}
