import { PassThrough } from 'node:stream';
import EventEmitter from 'node:events';

const {
  taskRunsStampMilestoneMock,
  getHarnessModelOverrideMock,
  resolveBuiltInMcpServersMock,
  subscribeHarnessCallbacksMock,
  startOpenCodeServerHarnessMock,
} = vi.hoisted(() => ({
  taskRunsStampMilestoneMock: vi.fn().mockResolvedValue(undefined),
  getHarnessModelOverrideMock: vi.fn(),
  resolveBuiltInMcpServersMock: vi.fn(() => []),
  subscribeHarnessCallbacksMock: vi.fn(() =>
    Object.assign(
      vi.fn(async () => {}),
      {
        flushPendingCompletionEvents: vi.fn(async () => {}),
      },
    ),
  ),
  startOpenCodeServerHarnessMock: vi.fn(),
}));

vi.mock('@roomote/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/types')>();

  getHarnessModelOverrideMock.mockImplementation(
    actual.getHarnessModelOverride,
  );

  return {
    ...actual,
    getHarnessModelOverride: getHarnessModelOverrideMock,
  };
});

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    taskRuns: {
      stampMilestone: taskRunsStampMilestoneMock,
    },
  },
}));

vi.mock('../../sandbox-server', () => ({
  startOpenCodeServerHarness: startOpenCodeServerHarnessMock,
}));

vi.mock('../../commands/setup/setup-mcps', () => ({
  resolveBuiltInMcpServers: resolveBuiltInMcpServersMock,
}));

vi.mock('../subscribe-harness-callbacks', () => ({
  subscribeHarnessCallbacks: subscribeHarnessCallbacksMock,
}));

import {
  ACP_ENVELOPE_EVENT_TYPES,
  TaskEventName,
  TaskPayloadKind,
  type ModelFallbackEntry,
  type TaskModelRole,
} from '@roomote/types';

import { createHarness } from '../create-harness';

function createPendingSubprocess(stdout = new PassThrough()) {
  return Object.assign(new Promise<never>(() => undefined), {
    stdout,
    kill: vi.fn(),
  });
}

function createLogger() {
  return {
    runId: 1,
    filePath: '/tmp/test.log',
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
  };
}

function createConnectedHarness() {
  return new (class extends EventEmitter {
    subscribe() {
      return () => {};
    }
    subscribeRuntimeOutput() {
      return () => {};
    }
    subscribeRuntimePersistedEnvelope() {
      return () => {};
    }
    subscribeRuntimeTurnCompleted() {
      return () => {};
    }
    subscribeTaskMessageEnvelope() {
      return () => {};
    }
    subscribeTurnCompleted() {
      return () => {};
    }
    get supportsNativeTurnSteering() {
      return false;
    }
    getPendingUserInputRequests() {
      return [];
    }
    getQueuedMessages() {
      return [];
    }
    getQueuedMessageSnapshots() {
      return [];
    }
    get isConnected() {
      return true;
    }
    sendCommand() {
      return true;
    }
    dispose() {}
  })();
}

interface FallbackStartOptions {
  activeModelId?: string;
  fallbackRole?: TaskModelRole;
  agentFallbacks?: Record<
    string,
    { role: TaskModelRole; activeModelId: string }
  >;
  resolveNextFallback: (
    role: TaskModelRole,
    activeModelId: string,
  ) => ModelFallbackEntry | null;
  getTriedModels: (role: TaskModelRole, activeModelId: string) => string[];
}

/** Runs the real harness factory and plays the worker's part of a switch. */
async function createFallbackHarness(options: {
  runtimeEnv: Record<string, string>;
  taskRun?: Record<string, unknown>;
}) {
  const spawned: Array<ReturnType<typeof createConnectedHarness>> = [];
  startOpenCodeServerHarnessMock.mockImplementation(async () => {
    const harness = createConnectedHarness();
    spawned.push(harness);
    return { harness, subprocess: createPendingSubprocess() };
  });
  const taskRun = {
    id: 9,
    taskId: 'task-9',
    payload: {} as Record<string, unknown>,
    ...options.taskRun,
  };
  const logger = createLogger();
  const result = await createHarness({
    harnessType: 'opencode-server',
    workspacePath: '/tmp/workspace',
    runtimeEnv: options.runtimeEnv,
    harnessSessionId: undefined,
    cancelSignal: new AbortController().signal,
    integrations: {} as never,
    mcpTaskEnv: {},
    taskRun: taskRun as never,
    callbacks: {} as never,
    context: {} as never,
    logger,
  });
  const start = () =>
    startOpenCodeServerHarnessMock.mock.lastCall?.[0] as FallbackStartOptions;
  const current = () => spawned.at(-1)!;
  const requestFallback = (
    role: TaskModelRole,
    fromModelId: string,
    toModelId: string,
  ) =>
    current().emit('modelFallbackRequested', { role, fromModelId, toModelId });
  const respawn = async () =>
    await result.harness.requestReconnect?.({ reason: 'test' });

  return {
    logger,
    result,
    start,
    current,
    requestFallback,
    respawn,
    endTurn: (eventName: TaskEventName = TaskEventName.TaskCompleted) =>
      current().emit('taskEvent', { eventName, payload: ['ses_1'] }),
    prompt: (source?: string) =>
      current().emit('runtimePersistedEnvelope', {
        eventType: ACP_ENVELOPE_EVENT_TYPES.UserPrompt,
        metadata: { sessionId: 'ses_1', ...(source ? { source } : {}) },
      }),
    next: (role: TaskModelRole, activeModelId: string) =>
      start().resolveNextFallback(role, activeModelId)?.modelId ?? null,
    async switchMain(fromModelId: string, toModelId: string) {
      requestFallback(start().fallbackRole!, fromModelId, toModelId);
      taskRun.payload = {
        ...taskRun.payload,
        harnessModelOverrides: { 'opencode-server': toModelId },
      };
      await respawn();
    },
    async switchAgent(
      role: TaskModelRole,
      fromModelId: string,
      toModelId: string,
    ) {
      requestFallback(role, fromModelId, toModelId);
      taskRun.payload = {
        ...taskRun.payload,
        modelRoleOverrides: { [role]: { model: toModelId } },
      };
      await respawn();
    },
  };
}

const chainOf = (...modelIds: string[]) =>
  JSON.stringify(
    modelIds.map((modelId) => ({ modelId, reasoningEffort: null })),
  );

describe('createHarness', () => {
  beforeEach(() => {
    taskRunsStampMilestoneMock.mockReset();
    taskRunsStampMilestoneMock.mockResolvedValue(undefined);
    getHarnessModelOverrideMock.mockClear();
    resolveBuiltInMcpServersMock.mockReset();
    resolveBuiltInMcpServersMock.mockReturnValue([]);
    subscribeHarnessCallbacksMock.mockClear();
    startOpenCodeServerHarnessMock.mockReset();
  });

  it('strips source-control tokens from the long-lived harness env while keeping BASH_ENV', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        GITLAB_TOKEN: 'glpat_stale',
        GITEA_TOKEN: 'gitea_stale',
        ADO_TOKEN: 'ado_stale',
        BASH_ENV: '/home/testuser/.roomote/env.sh',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'session-1',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
      }),
    );
  });

  it('passes the reconnectable session id through to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'thread-resume-123',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        initialSessionId: 'thread-resume-123',
      }),
    );
  });

  it('passes an OpenCode model override to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 4,
        taskId: 'task-4',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
          reasoningEffort: 'high',
        },
      } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        modelOverride: 'provider-id/model-id',
        reasoningEffortOverride: 'high',
      }),
    );
    expect(getHarnessModelOverrideMock).toHaveBeenCalledTimes(1);
  });

  it('builds subagent fallbacks against the effective coding model when roles inherit it', async () => {
    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess: createPendingSubprocess(),
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        R_MODEL: 'openai/gpt-coding',
        R_VISION_MODEL_FALLBACK: 'anthropic/vision-fallback',
        R_VISION_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        R_EXPLORE_MODEL: 'openai/explore',
        R_EXPLORE_MODEL_FALLBACK: 'anthropic/explore-fallback',
        R_PLANNING_MODEL_FALLBACK: 'openai/gpt-coding',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 6, taskId: 'task-6', payload: {} } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as {
      agentFallbacks?: Record<string, unknown>;
    };
    expect(startOptions.agentFallbacks).toEqual({
      visual: {
        role: 'vision',
        activeModelId: 'openai/gpt-coding',
      },
      judge: {
        role: 'vision',
        activeModelId: 'openai/gpt-coding',
      },
      explore: {
        role: 'explore',
        activeModelId: 'openai/explore',
      },
    });
  });

  it('uses the per-task model override as the inherited subagent model', async () => {
    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess: createPendingSubprocess(),
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        R_MODEL: 'openai/gpt-coding',
        R_PLANNING_MODEL_FALLBACK: 'anthropic/advisor-fallback',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 7,
        taskId: 'task-7',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
        },
      } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as {
      agentFallbacks?: Record<string, unknown>;
    };
    expect(startOptions.agentFallbacks).toEqual({
      advisor: {
        role: 'planning',
        activeModelId: 'provider-id/model-id',
      },
    });
  });

  it('overlays per-task model role overrides onto the spawn env and re-reads them on respawn', async () => {
    const firstHarness = createConnectedHarness();
    const secondHarness = createConnectedHarness();

    startOpenCodeServerHarnessMock
      .mockResolvedValueOnce({
        harness: firstHarness,
        subprocess: createPendingSubprocess(),
      })
      .mockResolvedValueOnce({
        harness: secondHarness,
        subprocess: createPendingSubprocess(),
      });

    const taskRun = {
      id: 7,
      taskId: 'task-7',
      payload: {
        modelRoleOverrides: {
          planning: {
            model: 'openrouter/test/planner',
            reasoningEffort: 'max',
          },
          explore: { reasoningEffort: 'low' },
        },
      },
    };

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: taskRun as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
          R_PLANNING_MODEL: 'openrouter/test/planner',
          R_PLANNING_MODEL_REASONING_EFFORT: 'max',
          R_EXPLORE_MODEL_REASONING_EFFORT: 'low',
        },
      }),
    );

    // A live model-settings update mutates the shared payload and restarts
    // the harness; the respawn must pick up the current overrides.
    taskRun.payload.modelRoleOverrides = {
      planning: { model: 'openrouter/test/other-planner' },
    } as never;
    firstHarness.emit('disconnected');

    await vi.waitFor(() =>
      expect(startOpenCodeServerHarnessMock).toHaveBeenCalledTimes(2),
    );
    expect(startOpenCodeServerHarnessMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
          R_PLANNING_MODEL: 'openrouter/test/other-planner',
        },
      }),
    );
  });

  it('starts opencode-server with its model override and generated prompt inputs', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'ses_resume',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 6,
        taskId: 'task-6',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
        },
      } as never,
      developerInstructionsContent: 'developer instructions',
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
        },
        initialSessionId: 'ses_resume',
        modelOverride: 'provider-id/model-id',
        developerInstructionsContent: 'developer instructions',
      }),
    );
    expect(getHarnessModelOverrideMock).toHaveBeenCalledWith(
      {
        'opencode-server': 'provider-id/model-id',
      },
      'opencode-server',
    );
  });

  it('passes the queued actor-scope hook through to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();
    const beforeQueuedPrompt = vi.fn();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 5, taskId: 'task-5' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
      prepareQueuedPromptActorScope: beforeQueuedPrompt,
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as
      | {
          beforeQueuedPrompt?: (input: {
            userId?: string;
            clientMessageId?: string;
            kind: 'queuedPrompt' | 'userInputAnswer';
          }) => Promise<unknown>;
        }
      | undefined;

    expect(startOptions?.beforeQueuedPrompt).toBeTypeOf('function');
    await expect(
      startOptions?.beforeQueuedPrompt?.({
        userId: 'user-2',
        clientMessageId: 'slack:1710000000.456',
        kind: 'queuedPrompt',
      }),
    ).resolves.toBeUndefined();
    expect(beforeQueuedPrompt).toHaveBeenCalledWith('user-2', {
      kind: 'queuedPrompt',
      clientMessageId: 'slack:1710000000.456',
    });
  });

  it('stamps harnessStartedAt once the harness subprocess is alive', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'session-1',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 77, taskId: 'task-77' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(taskRunsStampMilestoneMock).toHaveBeenCalledWith({
      runId: 77,
      field: 'harnessStartedAt',
    });
  });

  it('starts OpenCode with the resolved MCP map and remounts with refreshed MCPs on reconnect', async () => {
    const initialHarness = createConnectedHarness();
    const reconnectedHarness = createConnectedHarness();
    const initialSubprocess = createPendingSubprocess(new PassThrough());
    const reconnectedSubprocess = createPendingSubprocess(new PassThrough());
    const integrations = {
      userMcpServers: {
        roomote: {
          url: 'https://actor-a.example/mcp',
        },
      },
    };

    startOpenCodeServerHarnessMock
      .mockResolvedValueOnce({
        harness: initialHarness,
        subprocess: initialSubprocess,
      })
      .mockResolvedValueOnce({
        harness: reconnectedHarness,
        subprocess: reconnectedSubprocess,
      });
    resolveBuiltInMcpServersMock.mockImplementation(((...args: unknown[]) => {
      const currentIntegrations = args[1] as typeof integrations;
      return currentIntegrations.userMcpServers ?? ({} as never);
    }) as never);

    const result = await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        BASH_ENV: '/home/testuser/.roomote/env.sh',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: integrations as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
        cancelSignal: expect.any(AbortSignal),
        logger: expect.any(Object),
        mcpServers: {
          roomote: {
            url: 'https://actor-a.example/mcp',
          },
        },
        initialSessionId: undefined,
      }),
    );
    expect(getHarnessModelOverrideMock).not.toHaveBeenCalled();
    expect(result.harness.requestReconnect).toBeTypeOf('function');
    expect(taskRunsStampMilestoneMock).toHaveBeenCalledWith({
      runId: 1,
      field: 'harnessStartedAt',
    });
    expect(subscribeHarnessCallbacksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harness: result.harness,
        taskRun: { id: 1, taskId: 'task-1' },
      }),
    );
    expect(result.getSubprocess()).toBe(initialSubprocess);
    expect(result.flushPendingCompletionEvents).toBeTypeOf('function');

    integrations.userMcpServers = {
      roomote: {
        url: 'https://actor-b.example/mcp',
      },
    };

    await result.harness.requestReconnect?.({
      reason: 'actor-scoped MCP refresh for actor-b',
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
        cancelSignal: expect.any(AbortSignal),
        logger: expect.any(Object),
        mcpServers: {
          roomote: {
            url: 'https://actor-b.example/mcp',
          },
        },
        initialSessionId: undefined,
      }),
    );
    expect(result.getSubprocess()).toBe(reconnectedSubprocess);
  });

  describe('model fallback lists', () => {
    const MODEL_A = 'openai/model-a';
    const MODEL_B = 'anthropic/model-b';
    const MODEL_C = 'google/model-c';
    const codingEnv = {
      R_MODEL: MODEL_A,
      R_MODEL_FALLBACK: MODEL_B,
      R_MODEL_FALLBACK_CHAIN: chainOf(MODEL_B, MODEL_C),
    };
    const exploreEnv = {
      R_MODEL: 'openai/main',
      R_EXPLORE_MODEL: MODEL_A,
      R_EXPLORE_MODEL_FALLBACK: MODEL_B,
      R_EXPLORE_MODEL_FALLBACK_CHAIN: chainOf(MODEL_B, MODEL_C),
    };

    it.each([TaskEventName.TaskCompleted, TaskEventName.TaskAborted])(
      'tries each model once across respawns and starts over after %s',
      async (endEvent) => {
        const task = await createFallbackHarness({ runtimeEnv: codingEnv });
        expect(task.start()).toMatchObject({
          fallbackRole: 'coding',
          activeModelId: MODEL_A,
        });
        expect(task.next('coding', MODEL_A)).toBe(MODEL_B);

        await task.switchMain(MODEL_A, MODEL_B);
        expect(task.start().activeModelId).toBe(MODEL_B);
        expect(task.next('coding', MODEL_B)).toBe(MODEL_C);

        await task.switchMain(MODEL_B, MODEL_C);
        expect(task.next('coding', MODEL_C)).toBeNull();
        expect(task.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining(
            `Models tried: ${MODEL_A}, ${MODEL_B}, ${MODEL_C}.`,
          ),
        );
        expect(task.start().getTriedModels('coding', MODEL_C)).toEqual([
          MODEL_A,
          MODEL_B,
          MODEL_C,
        ]);

        task.endTurn(endEvent);
        expect(task.start().getTriedModels('coding', MODEL_C)).toEqual([
          MODEL_C,
        ]);
        expect(task.next('coding', MODEL_C)).toBe(MODEL_B);
      },
    );

    it('uses the single fallback variables and stops after them', async () => {
      const task = await createFallbackHarness({
        runtimeEnv: {
          R_MODEL: MODEL_A,
          R_MODEL_FALLBACK: MODEL_B,
          R_MODEL_FALLBACK_REASONING_EFFORT: 'high',
        },
      });
      expect(task.start().resolveNextFallback('coding', MODEL_A)).toEqual({
        modelId: MODEL_B,
        reasoningEffort: 'high',
      });

      await task.switchMain(MODEL_A, MODEL_B);
      expect(task.next('coding', MODEL_B)).toBeNull();
    });

    it('uses the review fallbacks for a pull request review', async () => {
      const task = await createFallbackHarness({
        runtimeEnv: {
          ...codingEnv,
          R_CODE_REVIEW_MODEL: 'openai/review',
          R_CODE_REVIEW_MODEL_FALLBACK: MODEL_C,
          R_CODE_REVIEW_MODEL_FALLBACK_CHAIN: chainOf(MODEL_C, MODEL_B),
        },
        taskRun: { payloadKind: TaskPayloadKind.GithubPrReview },
      });
      expect(task.start()).toMatchObject({
        fallbackRole: 'codeReview',
        activeModelId: 'openai/review',
      });
      expect(task.next('codeReview', 'openai/review')).toBe(MODEL_C);

      await task.switchMain('openai/review', MODEL_C);
      expect(task.next('codeReview', MODEL_C)).toBe(MODEL_B);

      task.endTurn();
      expect(task.start().getTriedModels('codeReview', MODEL_C)).toEqual([
        MODEL_C,
      ]);
    });

    it('does not pass a fallback role without fallbacks', async () => {
      const task = await createFallbackHarness({
        runtimeEnv: { R_MODEL: MODEL_A },
      });
      expect(task.start().fallbackRole).toBeUndefined();
      expect(task.start().agentFallbacks).toBeUndefined();
    });

    it('keeps failures when a turn event arrives during a switch', async () => {
      const task = await createFallbackHarness({ runtimeEnv: codingEnv });
      await task.switchMain(MODEL_A, MODEL_B);
      task.requestFallback('coding', MODEL_B, MODEL_C);
      task.endTurn();
      await task.switchMain(MODEL_B, MODEL_C);

      expect(task.next('coding', MODEL_C)).toBeNull();
      expect(task.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`tried: ${MODEL_A}, ${MODEL_B}, ${MODEL_C}.`),
      );
    });

    it('skips a fallback that could not be stored', async () => {
      const task = await createFallbackHarness({ runtimeEnv: codingEnv });
      task.requestFallback('coding', MODEL_A, MODEL_B);
      task.result.markFallbackTargetUnavailable('coding', MODEL_B);
      await task.respawn();

      expect(task.start().activeModelId).toBe(MODEL_A);
      expect(task.next('coding', MODEL_A)).toBe(MODEL_C);
      expect(task.start().getTriedModels('coding', MODEL_A)).toEqual([MODEL_A]);
    });

    it('moves a subagent through its own list', async () => {
      const task = await createFallbackHarness({ runtimeEnv: exploreEnv });
      expect(task.start().agentFallbacks).toEqual({
        explore: { role: 'explore', activeModelId: MODEL_A },
      });

      await task.switchAgent('explore', MODEL_A, MODEL_B);
      await task.switchAgent('explore', MODEL_B, MODEL_C);
      expect(task.start().agentFallbacks?.explore?.activeModelId).toBe(MODEL_C);
      expect(task.next('explore', MODEL_C)).toBeNull();

      task.endTurn();
      task.prompt();
      expect(task.next('explore', MODEL_C)).toBe(MODEL_B);
    });

    it('keeps an exhausted single subagent fallback registered for the request', async () => {
      const task = await createFallbackHarness({
        runtimeEnv: {
          R_EXPLORE_MODEL: MODEL_A,
          R_EXPLORE_MODEL_FALLBACK: MODEL_B,
        },
      });
      await task.switchAgent('explore', MODEL_A, MODEL_B);

      expect(task.start().agentFallbacks).toEqual({
        explore: { role: 'explore', activeModelId: MODEL_B },
      });
      expect(task.next('explore', MODEL_B)).toBeNull();
      expect(task.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`Models tried: ${MODEL_A}, ${MODEL_B}.`),
      );
    });

    it('keeps subagent failures until the next request', async () => {
      const task = await createFallbackHarness({ runtimeEnv: exploreEnv });
      await task.switchAgent('explore', MODEL_A, MODEL_B);
      task.prompt();
      await task.switchAgent('explore', MODEL_B, MODEL_C);

      // A message during the turn joins the same request.
      task.prompt();
      expect(task.next('explore', MODEL_C)).toBeNull();

      // A failed background delegation wakes the agent without a prompt.
      task.endTurn();
      expect(task.next('explore', MODEL_C)).toBeNull();
      task.prompt('model-fallback-recovery');
      task.prompt('opencode-provider-error-recovery');
      expect(task.next('explore', MODEL_C)).toBeNull();

      task.prompt();
      expect(task.next('explore', MODEL_C)).toBe(MODEL_B);
    });

    it('logs an exhausted list once per request', async () => {
      const task = await createFallbackHarness({ runtimeEnv: codingEnv });
      await task.switchMain(MODEL_A, MODEL_B);
      await task.switchMain(MODEL_B, MODEL_C);
      task.next('coding', MODEL_C);
      task.next('coding', MODEL_C);

      expect(
        task.logger.warn.mock.calls.filter(([message]) =>
          String(message).includes('No fallback model is left'),
        ),
      ).toHaveLength(1);
    });

    it('ends the walk when the stored model keeps an older id of the failed model', async () => {
      const activeModelId = 'vercel/spacexai/grok-4.6';
      const task = await createFallbackHarness({
        runtimeEnv: codingEnv,
        taskRun: {
          payload: {
            harnessModelOverrides: { 'opencode-server': 'vercel/xai/grok-4.6' },
          },
        },
      });

      for (const target of [MODEL_B, MODEL_C]) {
        expect(task.start().activeModelId).toBe(activeModelId);
        expect(task.next('coding', activeModelId)).toBe(target);
        task.requestFallback('coding', activeModelId, target);
        task.result.markFallbackTargetUnavailable('coding', target);
        await task.respawn();
      }
      expect(task.next('coding', activeModelId)).toBeNull();
    });
  });
});
