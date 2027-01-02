import {
  db,
  deploymentSettings,
  eq,
  resolveEffectiveModelRuntimeEnv,
  userFactory,
} from '@roomote/db/server';
import { TASK_MODEL_ROLES, TASK_MODEL_ROLE_DESCRIPTORS } from '@roomote/types';

import type { UserAuthSuccess } from '@/types';

import { updateModelFallbackConfigCommand } from './index';

const PRIMARY = 'openrouter/openai/gpt-5.4';
const LEGACY_FALLBACK = 'openrouter/z-ai/glm-5.2';
const SONNET = 'anthropic/claude-sonnet-4';
const CUSTOM = 'openrouter/example/custom';

async function deleteDefaultSettings() {
  await db
    .delete(deploymentSettings)
    .where(eq(deploymentSettings.id, 'default'));
}

const resolveModelEnv = () =>
  resolveEffectiveModelRuntimeEnv({ runtimeEnv: {}, deploymentEnvVars: {} });

// Real Postgres for both the save and the runtime read: the stored shape is
// what lets the previous release keep using the first fallback.
describe('persisted model fallback lists', () => {
  let adminAuth: UserAuthSuccess;

  beforeEach(async () => {
    for (const role of TASK_MODEL_ROLES) {
      vi.stubEnv(TASK_MODEL_ROLE_DESCRIPTORS[role].modelEnvVar, undefined);
    }
    await deleteDefaultSettings();
    const admin = await userFactory.create();
    adminAuth = {
      success: true,
      userType: 'user',
      userId: admin.id,
      isAdmin: true,
    } as UserAuthSuccess;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await deleteDefaultSettings();
  });

  it('resolves a list saved over a single fallback in its saved order', async () => {
    const modelIds = [PRIMARY, LEGACY_FALLBACK, SONNET, CUSTOM];
    await db.insert(deploymentSettings).values({
      id: 'default',
      taskModelSettings: {
        models: modelIds.map((id) => ({
          id,
          displayName: id,
          family: 'Test',
        })),
        allowedModelIds: modelIds,
        defaultModelId: PRIMARY,
      },
      modelFallbackConfig: {
        enabled: true,
        roles: {
          coding: { modelId: LEGACY_FALLBACK, reasoningEffort: 'high' },
        },
      },
    });

    const legacyEnv = await resolveModelEnv();
    expect(legacyEnv.R_MODEL_FALLBACK).toBe(LEGACY_FALLBACK);
    expect(legacyEnv).not.toHaveProperty('R_MODEL_FALLBACK_CHAIN');

    const coding = [
      { modelId: SONNET, reasoningEffort: 'high' as const },
      { modelId: CUSTOM, reasoningEffort: 'low' as const },
      { modelId: LEGACY_FALLBACK, reasoningEffort: 'medium' as const },
    ];
    await updateModelFallbackConfigCommand(adminAuth, {
      enabled: true,
      roles: { coding },
    });

    const [row] = await db
      .select({ modelFallbackConfig: deploymentSettings.modelFallbackConfig })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'));
    expect(row?.modelFallbackConfig).toEqual({
      enabled: true,
      roles: {
        coding: {
          modelId: SONNET,
          reasoningEffort: 'high',
          next: [
            { modelId: CUSTOM, reasoningEffort: 'low' },
            { modelId: LEGACY_FALLBACK, reasoningEffort: 'medium' },
          ],
        },
      },
    });

    const env = await resolveModelEnv();
    expect(env.R_MODEL_FALLBACK).toBe(SONNET);
    expect(env.R_MODEL_FALLBACK_REASONING_EFFORT).toBe('high');
    expect(JSON.parse(env.R_MODEL_FALLBACK_CHAIN!)).toEqual(coding);
  });
});
