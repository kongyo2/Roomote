import { bigint, pgTable, text } from 'drizzle-orm/pg-core';

export const taskInferenceUsageEvents = pgTable('task_inference_usage_events', {
  taskId: text('task_id').notNull(),
  inputTokens: bigint('input_tokens', { mode: 'number' }).notNull(),
  outputTokens: bigint('output_tokens', { mode: 'number' }).notNull(),
  totalTokens: bigint('total_tokens', { mode: 'number' }).notNull(),
  costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull(),
});
