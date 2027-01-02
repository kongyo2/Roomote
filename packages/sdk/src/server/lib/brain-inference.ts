import { readFileSync } from 'node:fs';

import { resolveModelProviderEnvValue } from '@roomote/db/server';
import { Env } from '@roomote/env';

const MODEL_TRANSLATIONS: ReadonlyArray<{
  kind: 'embedding' | 'chat';
  openai: string;
  openrouter: string;
}> = [
  {
    kind: 'embedding',
    openai: 'text-embedding-3-small',
    openrouter: 'openai/text-embedding-3-small',
  },
  {
    kind: 'embedding',
    openai: 'text-embedding-3-large',
    openrouter: 'openai/text-embedding-3-large',
  },
  { kind: 'chat', openai: 'gpt-5.6-luna', openrouter: 'openai/gpt-5.6-luna' },
];

export type BrainInferenceProviderId = 'openrouter' | 'openai';

const BRAIN_PROVIDER_PREFERENCE: readonly BrainInferenceProviderId[] = [
  'openrouter',
  'openai',
];

const BRAIN_PROVIDER_ENV_VAR_NAMES: Record<
  BrainInferenceProviderId,
  readonly string[]
> = {
  openrouter: ['R_BRAIN_OPENROUTER_API_KEY', 'OPENROUTER_API_KEY'],
  openai: ['R_BRAIN_OPENAI_API_KEY', 'OPENAI_API_KEY'],
};

const PROVIDER_CACHE_TTL_MS = 30_000;

let providerCache: {
  value: ResolvedBrainInference | null;
  expiresAtMs: number;
} | null = null;

export function resetBrainInferenceProviderCache(): void {
  providerCache = null;
}

export type ResolvedBrainInference = {
  providerId: BrainInferenceProviderId;
  apiKey: string;
};

export async function resolveBrainInferenceProvider(): Promise<ResolvedBrainInference | null> {
  const cached = providerCache;

  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const resolved = await readBrainInferenceProvider();

  providerCache = {
    value: resolved,
    expiresAtMs: Date.now() + PROVIDER_CACHE_TTL_MS,
  };

  return resolved;
}

export async function isBrainEmbeddingAvailable(): Promise<boolean> {
  if (Env.R_BRAIN_EMBEDDINGS_UPSTREAM_URL?.trim()) {
    return true;
  }

  return Boolean(await resolveBrainInferenceProvider());
}

async function readBrainInferenceProvider(): Promise<ResolvedBrainInference | null> {
  for (const providerId of BRAIN_PROVIDER_PREFERENCE) {
    const apiKey = await resolveModelProviderEnvValue(
      BRAIN_PROVIDER_ENV_VAR_NAMES[providerId],
    );

    if (apiKey?.trim()) {
      return { providerId, apiKey: apiKey.trim() };
    }
  }

  return null;
}

export function mapBrainModelName(
  requested: string,
  resolved: ResolvedBrainInference,
): string {
  const normalized = requested.trim();
  const row = MODEL_TRANSLATIONS.find(
    (entry) => entry.openai === normalized || entry.openrouter === normalized,
  );

  if (!row) {
    return normalized;
  }

  if (row.kind === 'chat') {
    const override = Env.R_BRAIN_MODEL?.trim();

    if (override) {
      return override;
    }
  }

  return resolved.providerId === 'openrouter' ? row.openrouter : row.openai;
}

export type BrainModelSummary = {
  synthesisModel: string;
  synthesisSource: 'default' | 'override';
  embeddingModel: string;
  embeddingDimensions: number | null;
};

export function describeBrainModels(
  providerId: BrainInferenceProviderId,
): BrainModelSummary {
  const override = Env.R_BRAIN_MODEL?.trim();
  const chat = MODEL_TRANSLATIONS.find((entry) => entry.kind === 'chat')!;
  const stockEmbedding = MODEL_TRANSLATIONS.find(
    (entry) => entry.kind === 'embedding',
  )!;
  const embeddingModel =
    Env.R_BRAIN_EMBEDDING_MODEL?.trim() ||
    (providerId === 'openrouter'
      ? stockEmbedding.openrouter
      : stockEmbedding.openai);
  const embeddingDimensions =
    Env.R_BRAIN_EMBEDDING_DIMENSIONS ??
    (embeddingModel.includes('text-embedding-3-large')
      ? 3072
      : embeddingModel.includes('text-embedding-3-small')
        ? 1536
        : null);

  return {
    synthesisModel:
      override || (providerId === 'openrouter' ? chat.openrouter : chat.openai),
    synthesisSource: override ? 'override' : 'default',
    embeddingModel,
    embeddingDimensions,
  };
}

export function getBrainGatewayToken(): string | null {
  const direct = Env.R_BRAIN_GATEWAY_TOKEN?.trim();

  if (direct) {
    return direct;
  }

  if (Env.R_BRAIN_GATEWAY_TOKEN_FILE) {
    try {
      return (
        readFileSync(Env.R_BRAIN_GATEWAY_TOKEN_FILE, 'utf8').trim() || null
      );
    } catch {
      return null;
    }
  }

  return null;
}
