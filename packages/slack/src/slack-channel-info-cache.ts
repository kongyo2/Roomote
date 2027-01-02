import {
  getRedis,
  REDIS_KEYS,
  SLACK_CHANNEL_INFO_CACHE_TTL_SECONDS,
  SLACK_CHANNEL_INFO_NEGATIVE_CACHE_TTL_SECONDS,
} from '@roomote/redis';

export type SlackChannelInfo = {
  name: string | null;
  isMember: boolean | null;
  isPrivate: boolean | null;
  notFound: boolean;
};

function isSlackChannelInfo(value: unknown): value is SlackChannelInfo {
  return (
    typeof value === 'object' &&
    value !== null &&
    'notFound' in value &&
    typeof (value as SlackChannelInfo).notFound === 'boolean'
  );
}

export class SlackChannelInfoCache {
  private readonly memo = new Map<string, Promise<SlackChannelInfo | null>>();

  constructor(private readonly scope: string | null = null) {}

  public resolve(
    channelId: string,
    load: () => Promise<SlackChannelInfo | null>,
  ): Promise<SlackChannelInfo | null> {
    const memoized = this.memo.get(channelId);

    if (memoized) {
      return memoized;
    }

    const pending = this.loadThroughSharedCache(channelId, load);
    this.memo.set(channelId, pending);

    return pending;
  }

  private async loadThroughSharedCache(
    channelId: string,
    load: () => Promise<SlackChannelInfo | null>,
  ): Promise<SlackChannelInfo | null> {
    const cached = await this.read(channelId);

    if (cached) {
      return cached;
    }

    const info = await load();

    if (info) {
      await this.write(channelId, info);
    }

    return info;
  }

  private key(channelId: string): string {
    return `${REDIS_KEYS.SLACK_CHANNEL_INFO}:${this.scope}:${channelId}`;
  }

  private async read(channelId: string): Promise<SlackChannelInfo | null> {
    if (!this.scope) {
      return null;
    }

    try {
      const raw = await getRedis().get(this.key(channelId));

      if (!raw) {
        return null;
      }

      const parsed: unknown = JSON.parse(raw);

      return isSlackChannelInfo(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private async write(
    channelId: string,
    info: SlackChannelInfo,
  ): Promise<void> {
    if (!this.scope) {
      return;
    }

    try {
      await getRedis().set(
        this.key(channelId),
        JSON.stringify(info),
        'EX',
        info.notFound || info.isMember === false
          ? SLACK_CHANNEL_INFO_NEGATIVE_CACHE_TTL_SECONDS
          : SLACK_CHANNEL_INFO_CACHE_TTL_SECONDS,
      );
    } catch {
      // Best effort; the caller still uses the freshly fetched value.
    }
  }
}
