vi.mock('@dotenvx/dotenvx', () => ({
  config: vi.fn(() => ({ parsed: {} })),
  get: vi.fn((key: string) => process.env[key]),
}));

vi.mock('@roomote/redis', async () => {
  const actual = await vi.importActual('@roomote/redis');
  return {
    ...actual,
    getRedis: vi.fn(() => ({
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      setex: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
      sadd: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
      eval: vi.fn().mockResolvedValue(0),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn().mockResolvedValue(undefined),
    })),
  };
});
