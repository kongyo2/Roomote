import { randomUUID } from 'node:crypto';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Env } from '@roomote/env';

import { scrubForMemoryCheck } from './memory-check-scrub';
import type { TypeSafeQuestion } from './typesafe-judgment';

const CAPTURE_PREFIX = 'judgment-capture';
const MAX_BYTES = 256 * 1024;
const MAX_CAPTURES_PER_HOUR = 600;

type JudgmentCaptureRecord = {
  version: 1;
  capturedAt: string;
  answeredBy: 'roomote' | 'typesafe' | 'openrouter' | 'vercel' | 'helper';
  state: unknown;
  questions: Record<string, TypeSafeQuestion>;
  answers: Record<string, unknown>;
};

let s3Client: S3Client | undefined;

function getS3Client(): S3Client {
  s3Client ??= new S3Client({
    endpoint: Env.S3_ENDPOINT,
    region: Env.S3_REGION,
    credentials: {
      accessKeyId: Env.S3_ACCESS_KEY_ID,
      secretAccessKey: Env.S3_SECRET_ACCESS_KEY,
    },
    forcePathStyle: true,
  });
  return s3Client;
}

let windowStart = 0;
let windowCount = 0;

function admit(now: number): boolean {
  if (now - windowStart >= 60 * 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= MAX_CAPTURES_PER_HOUR) return false;
  windowCount += 1;
  return true;
}

export function scrubJudgmentState(value: unknown): unknown {
  if (typeof value === 'string') return scrubForMemoryCheck(value);
  if (Array.isArray(value)) return value.map(scrubJudgmentState);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        scrubJudgmentState(entry),
      ]),
    );
  }
  return value;
}

export function isJudgmentCaptureEnabled(): boolean {
  return Env.R_JUDGMENT_CAPTURE === 'on';
}

export async function captureJudgment(params: {
  answeredBy: JudgmentCaptureRecord['answeredBy'];
  state: unknown;
  questions: Record<string, TypeSafeQuestion>;
  answers: Record<string, unknown>;
  send?: (command: PutObjectCommand) => Promise<unknown>;
  now?: () => number;
}): Promise<void> {
  try {
    const now = (params.now ?? Date.now)();
    if (!admit(now)) return;

    const record: JudgmentCaptureRecord = {
      version: 1,
      capturedAt: new Date(now).toISOString(),
      answeredBy: params.answeredBy,
      state: scrubJudgmentState(params.state),
      questions: params.questions,
      answers: params.answers,
    };
    const body = Buffer.from(JSON.stringify(record), 'utf8');
    if (body.length > MAX_BYTES) return;

    const day = record.capturedAt.slice(0, 10);
    const command = new PutObjectCommand({
      Bucket: Env.S3_BUCKET_ARTIFACTS,
      Key: `${CAPTURE_PREFIX}/${day}/${now}-${randomUUID()}.json`,
      Body: body,
      ContentType: 'application/json',
    });
    await (params.send ?? ((c) => getS3Client().send(c)))(command);
  } catch (error) {
    console.warn(
      `[JudgmentCapture] Failed to write a decision: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export function resetJudgmentCaptureWindow(): void {
  windowStart = 0;
  windowCount = 0;
}
