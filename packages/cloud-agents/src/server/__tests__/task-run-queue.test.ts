import Redis from 'ioredis-mock';

import { TASK_TIMEOUT_MS } from '@roomote/types';

import { TaskRunQueue, type TaskRunQueueEntry } from '../task-run-queue';

const QUEUE_KEY = 'queue:cloud-jobs:v2';
const SCOPES_KEY = 'queue:cloud-jobs:v2:scopes';
const ENTRIES_KEY = 'queue:cloud-jobs:v2:entries';
const ENTRY_SCOPES_KEY = 'queue:cloud-jobs:v2:entry-scopes';

const PREVIOUS_V2_ENQUEUE_SCRIPT = `
local incomingId = ARGV[1]
local incomingScope = ARGV[2]
local incomingRaw = ARGV[3]
local existingId = redis.call('HGET', KEYS[2], incomingScope)
local evictedId = ''

if existingId then
  redis.call('LREM', KEYS[1], 0, existingId)

  if existingId ~= incomingId then
    evictedId = existingId
    redis.call('HDEL', KEYS[3], existingId)
    redis.call('HDEL', KEYS[4], existingId)
  end
end

redis.call('HSET', KEYS[2], incomingScope, incomingId)
redis.call('HSET', KEYS[3], incomingId, incomingRaw)
redis.call('HSET', KEYS[4], incomingId, incomingScope)
redis.call('RPUSH', KEYS[1], incomingId)

return evictedId
`;

const PREVIOUS_V2_DEQUEUE_SCRIPT = `
local queueLength = redis.call('LLEN', KEYS[1])
local lockTtlSeconds = tonumber(ARGV[1])

for _ = 1, queueLength do
  local entryId = redis.call('LPOP', KEYS[1])

  if entryId then
    local rawValue = redis.call('HGET', KEYS[3], entryId)
    local entryScope = redis.call('HGET', KEYS[4], entryId)

    if rawValue and entryScope then
      local acquired = redis.call(
        'SET',
        entryScope,
        entryId,
        'EX',
        lockTtlSeconds,
        'NX'
      )

      if acquired then
        redis.call('HDEL', KEYS[3], entryId)
        redis.call('HDEL', KEYS[4], entryId)

        if redis.call('HGET', KEYS[2], entryScope) == entryId then
          redis.call('HDEL', KEYS[2], entryScope)
        end

        return rawValue
      end

      redis.call('RPUSH', KEYS[1], entryId)
    end
  end
end

return nil
`;

function createMockRedis() {
  return new Redis();
}

function createTestQueue(timeout = 1) {
  const redis = createMockRedis();
  return { queue: new TaskRunQueue({ redis, timeout }), redis };
}

function createTestEntry(id: number, scope: string): TaskRunQueueEntry {
  return { id, scope };
}

describe('TaskRunQueue - Basic Operations', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  describe('enqueue', () => {
    it('should enqueue a single entry', async () => {
      const entry = createTestEntry(1, 'scope-1');

      await queue.enqueue(entry);
      const dequeued = await queue.dequeue(false);

      expect(dequeued).toEqual(entry);
    });

    it('should enqueue multiple entries', async () => {
      const entries = [
        createTestEntry(1, 'scope-1'),
        createTestEntry(2, 'scope-2'),
        createTestEntry(3, 'scope-3'),
      ];

      for (const entry of entries) {
        await queue.enqueue(entry);
      }

      const dequeued1 = await queue.dequeue(false);
      const dequeued2 = await queue.dequeue(false);
      const dequeued3 = await queue.dequeue(false);

      expect(dequeued1).toEqual(entries[0]);
      expect(dequeued2).toEqual(entries[1]);
      expect(dequeued3).toEqual(entries[2]);
    });

    it('should preserve entry data', async () => {
      const entry = createTestEntry(42, 'test-scope-with-special-chars-!@#');

      await queue.enqueue(entry);
      const dequeued = await queue.dequeue(false);

      expect(dequeued?.id).toBe(42);
      expect(dequeued?.scope).toBe('test-scope-with-special-chars-!@#');
    });
  });

  describe('dequeue', () => {
    it('should dequeue entry in FIFO order', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-1'));
      await queue.enqueue(createTestEntry(2, 'scope-2'));
      await queue.enqueue(createTestEntry(3, 'scope-3'));

      const first = await queue.dequeue(false);
      const second = await queue.dequeue(false);
      const third = await queue.dequeue(false);

      expect(first?.id).toBe(1);
      expect(second?.id).toBe(2);
      expect(third?.id).toBe(3);
    });

    it('should return null from empty queue immediately', async () => {
      const result = await queue.dequeue(false);

      expect(result).toBeNull();
    });

    it('leaves delayed entries queued while dequeuing ready work behind them', async () => {
      const delayed = {
        ...createTestEntry(1, 'delayed-scope'),
        availableAt: Date.now() + 60_000,
      };
      const ready = createTestEntry(2, 'ready-scope');
      await queue.enqueue(delayed);
      await queue.enqueue(ready);

      await expect(queue.dequeue(false)).resolves.toEqual(ready);
      await expect(queue.dequeue(false)).resolves.toBeNull();
      await expect(redis.llen(QUEUE_KEY)).resolves.toBe(1);

      const nowReady = { ...delayed, availableAt: Date.now() - 1 };
      await queue.enqueue(nowReady);
      await expect(queue.dequeue(false)).resolves.toEqual(nowReady);
    });

    it('resets a delayed scope to the newest debounce deadline', async () => {
      const scope = 'debounced-scope';
      const older = {
        ...createTestEntry(1, scope),
        availableAt: Date.now() - 1,
      };
      const newer = {
        ...createTestEntry(2, scope),
        availableAt: Date.now() + 60_000,
      };

      await queue.enqueue(older);
      await expect(queue.enqueue(newer)).resolves.toEqual([
        { id: older.id, scope },
      ]);
      await expect(queue.dequeue(false)).resolves.toBeNull();
      await expect(redis.llen(QUEUE_KEY)).resolves.toBe(1);
    });

    it('preserves the existing entry when the incoming run requests first-wins semantics', async () => {
      const scope = 'first-wins-scope';
      const existing = createTestEntry(1, scope);
      const incoming = {
        ...createTestEntry(2, scope),
        preserveExisting: true,
      };

      await queue.enqueue(existing);
      await expect(queue.enqueue(incoming)).resolves.toEqual([
        { id: incoming.id, scope },
      ]);
      await expect(queue.dequeue(false)).resolves.toEqual(existing);
      await expect(queue.dequeue(false)).resolves.toBeNull();
    });

    it('removes a lingering entry and the scope pointer it owns', async () => {
      const scope = 'stale-scope';
      const stale = createTestEntry(1, scope);

      await queue.enqueue(stale);
      await expect(queue.getScopeEntryId(scope)).resolves.toBe(stale.id);

      await expect(queue.removeEntry(stale.id)).resolves.toBe(true);
      await expect(queue.getScopeEntryId(scope)).resolves.toBeNull();
      await expect(redis.llen(QUEUE_KEY)).resolves.toBe(0);
      await expect(
        redis.hget(ENTRIES_KEY, String(stale.id)),
      ).resolves.toBeNull();

      const incoming = { ...createTestEntry(2, scope), preserveExisting: true };
      await expect(queue.enqueue(incoming)).resolves.toEqual([]);
      await expect(queue.dequeue(false)).resolves.toEqual(incoming);
    });

    it('replaces a verified-stale pointer under first-wins', async () => {
      const scope = 'verified-stale-scope';
      const stale = createTestEntry(1, scope);
      const incoming = {
        ...createTestEntry(3, scope),
        preserveExisting: true,
        replaceStaleId: stale.id,
      };

      await queue.enqueue(stale);
      await expect(queue.enqueue(incoming)).resolves.toEqual([
        { id: stale.id, scope },
      ]);
      await expect(queue.getScopeEntryId(scope)).resolves.toBe(incoming.id);
      const queued = await queue.dequeue(false);
      expect(queued).toEqual({
        ...createTestEntry(3, scope),
        preserveExisting: true,
      });
      expect(queued).not.toHaveProperty('replaceStaleId');
    });

    it('keeps a replacement queued since the stale pointer was observed', async () => {
      const scope = 'replaced-stale-scope';
      const stale = createTestEntry(1, scope);
      const replacement = createTestEntry(2, scope);
      const incoming = {
        ...createTestEntry(3, scope),
        preserveExisting: true,
        replaceStaleId: stale.id,
      };

      await queue.enqueue(stale);
      await queue.enqueue(replacement);
      await expect(queue.enqueue(incoming)).resolves.toEqual([
        { id: incoming.id, scope },
      ]);
      await expect(queue.getScopeEntryId(scope)).resolves.toBe(replacement.id);
    });

    it('keeps a newer scope pointer when removing an older entry', async () => {
      const scope = 'shared-scope';
      const older = createTestEntry(1, scope);
      const newer = createTestEntry(2, scope);

      await queue.enqueue(older);
      await queue.enqueue(newer);

      await expect(queue.removeEntry(older.id)).resolves.toBe(false);
      await expect(queue.getScopeEntryId(scope)).resolves.toBe(newer.id);
    });

    it('should handle multiple enqueue/dequeue cycles', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-1'));
      const result1 = await queue.dequeue(false);
      expect(result1?.id).toBe(1);

      await queue.enqueue(createTestEntry(2, 'scope-2'));
      const result2 = await queue.dequeue(false);
      expect(result2?.id).toBe(2);

      await queue.enqueue(createTestEntry(3, 'scope-3'));
      const result3 = await queue.dequeue(false);
      expect(result3?.id).toBe(3);
    });
  });
});

describe('TaskRunQueue - Rolling Deploy Compatibility', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  it('uses the shared scope lock to keep delayed work from old v2 consumers', async () => {
    const delayed = {
      ...createTestEntry(43, 'shared-v2-scope'),
      availableAt: Date.now() + 60_000,
    };
    await queue.enqueue(delayed);

    const oldConsumerResult = await redis.eval(
      PREVIOUS_V2_DEQUEUE_SCRIPT,
      4,
      QUEUE_KEY,
      SCOPES_KEY,
      ENTRIES_KEY,
      ENTRY_SCOPES_KEY,
      Math.ceil(TASK_TIMEOUT_MS / 1000).toString(),
    );

    expect(oldConsumerResult).toBeUndefined();
    await expect(redis.llen(QUEUE_KEY)).resolves.toBe(1);
  });

  it('keeps the delay when an old v2 producer replaces the queued entry', async () => {
    const first = {
      ...createTestEntry(44, 'shared-v2-scope'),
      availableAt: Date.now() + 60_000,
    };
    const replacement = createTestEntry(45, first.scope);
    await queue.enqueue(first);

    await expect(
      redis.eval(
        PREVIOUS_V2_ENQUEUE_SCRIPT,
        4,
        QUEUE_KEY,
        SCOPES_KEY,
        ENTRIES_KEY,
        ENTRY_SCOPES_KEY,
        replacement.id.toString(),
        replacement.scope,
        JSON.stringify(replacement),
      ),
    ).resolves.toBe(first.id.toString());

    await expect(queue.dequeue(false)).resolves.toBeNull();
    await expect(redis.llen(QUEUE_KEY)).resolves.toBe(1);

    await redis.del(first.scope);
    await expect(queue.dequeue(false)).resolves.toEqual(replacement);
    await expect(queue.dequeue(false)).resolves.toBeNull();
  });
});

describe('TaskRunQueue - Scope-Based Locking', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  describe('lock acquisition', () => {
    it('should successfully dequeue when no lock exists', async () => {
      const entry = createTestEntry(1, 'new-scope');

      await queue.enqueue(entry);
      const dequeued = await queue.dequeue(false);

      expect(dequeued).toEqual(entry);
    });

    it('should acquire lock for dequeued entry', async () => {
      const scope = 'test-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.dequeue(false);

      const lockValue = await redis.get(scope);
      expect(lockValue).toBe('1');
    });

    it('should fail to dequeue second entry with same scope', async () => {
      const scope = 'repo:123';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(2);
      expect(first?.scope).toBe(scope);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();
    });
  });

  describe('lock collision handling', () => {
    it('should re-enqueue entry when lock acquisition fails', async () => {
      const scope = 'locked-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(2);

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(0);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();
    });

    it('should dequeue second entry after lock is released', async () => {
      const scope = 'repo:123';

      await queue.enqueue(createTestEntry(1, scope));

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(1);

      await queue.enqueue(createTestEntry(2, scope));

      const second = await queue.dequeue(false);
      expect(second).toBeNull();

      await queue.releaseLock(scope, 1);

      const third = await queue.dequeue(false);
      expect(third?.id).toBe(2);
    });

    it('should handle multiple entries with same scope', async () => {
      const scope = 'same-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));
      await queue.enqueue(createTestEntry(3, scope));

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(3);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();

      await queue.releaseLock(scope, 3);

      await queue.enqueue(createTestEntry(4, scope));

      const third = await queue.dequeue(false);
      expect(third?.id).toBe(4);
    });
  });

  describe('concurrent scopes', () => {
    it('should allow concurrent dequeue of different scopes', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-1'));
      await queue.enqueue(createTestEntry(2, 'scope-2'));
      await queue.enqueue(createTestEntry(3, 'scope-3'));

      const first = await queue.dequeue(false);
      const second = await queue.dequeue(false);
      const third = await queue.dequeue(false);

      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(third).not.toBeNull();

      const ids = [first?.id, second?.id, third?.id].sort();
      expect(ids).toEqual([1, 2, 3]);
    });

    it('should handle mixed same and different scopes', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-A'));
      await queue.enqueue(createTestEntry(2, 'scope-A'));
      await queue.enqueue(createTestEntry(3, 'scope-B'));
      await queue.enqueue(createTestEntry(4, 'scope-B'));

      const first = await queue.dequeue(false);
      const second = await queue.dequeue(false);

      expect(first?.id).toBe(2);
      expect(second?.id).toBe(4);

      const third = await queue.dequeue(false);
      expect(third).toBeNull();
    });
  });
});

describe('TaskRunQueue - Lock Management', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  describe('releaseLock', () => {
    it('should release lock successfully', async () => {
      const scope = 'scope-1';
      const entry = createTestEntry(1, scope);

      await queue.enqueue(entry);
      await queue.dequeue(false);

      const released = await queue.releaseLock(scope, entry.id);
      expect(released).toBe(true);
    });

    it('should return false for non-existent lock', async () => {
      const released = await queue.releaseLock('non-existent-scope', 1);
      expect(released).toBe(false);
    });

    it('should not release a lock owned by another run', async () => {
      const scope = 'owned-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.dequeue(false);

      expect(await queue.releaseLock(scope, 2)).toBe(false);
      expect(await redis.get(scope)).toBe('1');
    });

    it('should allow re-acquisition after release', async () => {
      const scope = 'reusable-scope';

      await queue.enqueue(createTestEntry(1, scope));
      const first = await queue.dequeue(false);
      expect(first?.id).toBe(1);

      await queue.releaseLock(scope, 1);

      await queue.enqueue(createTestEntry(2, scope));
      const second = await queue.dequeue(false);
      expect(second?.id).toBe(2);
    });

    it('should set lock with correct TTL', async () => {
      const scope = 'ttl-test-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.dequeue(false);

      const ttl = await redis.ttl(scope);
      const expectedTtl = Math.ceil(TASK_TIMEOUT_MS / 1000);

      expect(ttl).toBeGreaterThan(expectedTtl - 5);
      expect(ttl).toBeLessThanOrEqual(expectedTtl);
    });
  });
});

describe('TaskRunQueue - Edge Cases', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  describe('invalid data handling', () => {
    it('should handle invalid JSON gracefully', async () => {
      await redis.rpush(QUEUE_KEY, 'invalid-json{');
      await queue.enqueue(createTestEntry(1, 'valid'));

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(1);
    });

    it('should skip entries with missing id', async () => {
      await redis.rpush(QUEUE_KEY, JSON.stringify({ scope: 'missing-id' }));
      await queue.enqueue(createTestEntry(1, 'valid'));

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(1);
    });

    it('should skip entries with missing scope', async () => {
      await redis.rpush(QUEUE_KEY, JSON.stringify({ id: 999 }));
      await queue.enqueue(createTestEntry(1, 'valid'));

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(1);
    });

    it('should handle entries with extra properties', async () => {
      const entryWithExtra = {
        id: 1,
        scope: 'valid-scope',
        extraField: 'should-be-ignored',
        anotherExtra: 123,
      };

      await queue.enqueue(entryWithExtra);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(1);
      expect(result?.scope).toBe('valid-scope');
    });
  });

  describe('retry behavior', () => {
    it('should detect and skip duplicate entries', async () => {
      const entry = createTestEntry(1, 'scope-1');
      await queue.enqueue(entry);
      await redis.rpush(QUEUE_KEY, entry.id.toString());

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(1);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();
    });

    it('should return null on the second dequeue when all entries have the same locked scope', async () => {
      const scope = 'locked-scope';

      for (let i = 0; i < 10; i++) {
        await queue.enqueue(createTestEntry(i, scope));
      }

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(9);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();
    });
  });

  describe('data types', () => {
    it('should handle numeric scope values correctly', async () => {
      const entry = createTestEntry(1, '12345');

      await queue.enqueue(entry);
      const result = await queue.dequeue(false);

      expect(result?.scope).toBe('12345');
    });

    it('should handle special characters in scope', async () => {
      const specialScopes = [
        'user/repo:123',
        'org:project-name',
        'scope_with_underscores',
        'scope-with-dashes',
        'scope.with.dots',
        'scope:with:colons',
      ];

      for (let i = 0; i < specialScopes.length; i++) {
        const scope = specialScopes[i];
        if (scope) {
          await queue.enqueue(createTestEntry(i, scope));
        }
      }

      for (let i = 0; i < specialScopes.length; i++) {
        const result = await queue.dequeue(false);
        const expectedScope = specialScopes[i];
        if (expectedScope) {
          expect(result?.scope).toBe(expectedScope);
        }
      }
    });

    it('should handle very long scope strings', async () => {
      const longScope = 'a'.repeat(1000);

      await queue.enqueue(createTestEntry(1, longScope));
      const result = await queue.dequeue(false);

      expect(result?.scope).toBe(longScope);
    });
  });
});

describe('TaskRunQueue - Re-enqueue Behavior', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  it('should re-enqueue entry when lock acquisition fails', async () => {
    const scope = 'retry-scope';

    await queue.enqueue(createTestEntry(1, scope));

    const first = await queue.dequeue(false);
    expect(first?.id).toBe(1);

    await queue.enqueue(createTestEntry(2, scope));

    const second = await queue.dequeue(false);
    expect(second).toBeNull();

    const queueLength = await redis.llen(QUEUE_KEY);
    expect(queueLength).toBe(1);

    await queue.releaseLock(scope, 1);
    const third = await queue.dequeue(false);
    expect(third?.id).toBe(2);
  });
});

describe('TaskRunQueue - Scope Deduplication', () => {
  let queue: TaskRunQueue;
  let redis: InstanceType<typeof Redis>;

  beforeEach(() => {
    const setup = createTestQueue(1);
    queue = setup.queue;
    redis = setup.redis;
  });

  afterEach(async () => {
    await redis.flushall();
  });

  describe('basic deduplication', () => {
    it('should replace existing entry with same scope when enqueueing', async () => {
      const scope = 'same-scope';

      await queue.enqueue(createTestEntry(1, scope));

      const evicted = await queue.enqueue(createTestEntry(2, scope));

      expect(evicted).toEqual([createTestEntry(1, scope)]);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(2);
      expect(result?.scope).toBe(scope);

      const nextResult = await queue.dequeue(false);
      expect(nextResult).toBeNull();
    });

    it('should keep only the latest entry when multiple entries with same scope are enqueued', async () => {
      const scope = 'duplicate-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));
      await queue.enqueue(createTestEntry(3, scope));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(1);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(3);
    });

    it('atomically keeps one winner across concurrent producers', async () => {
      const scope = 'concurrent-scope';

      await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          queue.enqueue(createTestEntry(index + 1, scope)),
        ),
      );

      expect(await redis.llen(QUEUE_KEY)).toBe(1);
      expect((await queue.dequeue(false))?.scope).toBe(scope);
      expect(await queue.dequeue(false)).toBeNull();
    });

    it('should preserve entries with different scopes', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-A'));
      await queue.enqueue(createTestEntry(2, 'scope-B'));
      await queue.enqueue(createTestEntry(3, 'scope-C'));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(3);

      const first = await queue.dequeue(false);
      const second = await queue.dequeue(false);
      const third = await queue.dequeue(false);

      expect(first?.id).toBe(1);
      expect(second?.id).toBe(2);
      expect(third?.id).toBe(3);
    });
  });

  describe('mixed scopes', () => {
    it('should handle mix of duplicate and unique scopes', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-A'));
      await queue.enqueue(createTestEntry(2, 'scope-B'));
      await queue.enqueue(createTestEntry(3, 'scope-A'));
      await queue.enqueue(createTestEntry(4, 'scope-C'));
      await queue.enqueue(createTestEntry(5, 'scope-B'));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(3);

      const results = [];
      for (let i = 0; i < 3; i++) {
        const result = await queue.dequeue(false);
        if (result) {
          results.push(result);
        }
      }

      const ids = results.map((r) => r.id).sort();
      expect(ids).toEqual([3, 4, 5]);
    });

    it('should maintain FIFO order for entries with different scopes after deduplication', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-A'));
      await queue.enqueue(createTestEntry(2, 'scope-B'));
      await queue.enqueue(createTestEntry(3, 'scope-C'));
      await queue.enqueue(createTestEntry(4, 'scope-B'));

      const first = await queue.dequeue(false);
      const second = await queue.dequeue(false);
      const third = await queue.dequeue(false);

      expect(first?.id).toBe(1);
      expect(first?.scope).toBe('scope-A');
      expect(second?.id).toBe(3);
      expect(second?.scope).toBe('scope-C');
      expect(third?.id).toBe(4);
      expect(third?.scope).toBe('scope-B');
    });
  });

  describe('deduplication with locking', () => {
    it('should deduplicate even when lock is held', async () => {
      const scope = 'locked-scope';

      await queue.enqueue(createTestEntry(1, scope));
      const first = await queue.dequeue(false);
      expect(first?.id).toBe(1);

      await queue.enqueue(createTestEntry(2, scope));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(1);

      await queue.releaseLock(scope, 1);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(2);
    });

    it('should handle deduplication during re-enqueue', async () => {
      const scope = 'test-scope';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));

      const first = await queue.dequeue(false);
      expect(first?.id).toBe(2);

      const second = await queue.dequeue(false);
      expect(second).toBeNull();

      await queue.enqueue(createTestEntry(3, scope));

      await queue.releaseLock(scope, 2);

      const third = await queue.dequeue(false);
      expect(third?.id).toBe(3);
    });
  });

  describe('edge cases', () => {
    it('should handle deduplication with invalid entries in queue', async () => {
      const scope = 'valid-scope';

      await redis.rpush(QUEUE_KEY, 'invalid-json');

      await queue.enqueue(createTestEntry(1, scope));

      await queue.enqueue(createTestEntry(2, scope));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(2);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(2);
    });

    it('should handle empty queue deduplication', async () => {
      await queue.enqueue(createTestEntry(1, 'scope-1'));

      const queueLength = await redis.llen(QUEUE_KEY);
      expect(queueLength).toBe(1);

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(1);
    });

    it('should handle deduplication with special character scopes', async () => {
      const scope = 'repo/name:pr-123';

      await queue.enqueue(createTestEntry(1, scope));
      await queue.enqueue(createTestEntry(2, scope));

      const result = await queue.dequeue(false);
      expect(result?.id).toBe(2);
      expect(result?.scope).toBe(scope);

      const nextResult = await queue.dequeue(false);
      expect(nextResult).toBeNull();
    });
  });
});
