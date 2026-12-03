import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const schema = z.object({
  /** Provider-requested budget per review (passed as --max-budget-usd; not a guaranteed hard cap). */
  reviewBudgetUsd: z.number().positive().max(10).default(0.3),
  reviewTimeoutMs: z.number().int().min(1_000).max(30 * 60_000).default(10 * 60_000),
  claudeBin: z.string().min(1).default('claude'),
  /** AI trainer. Per-call budget is a provider-requested limit, not a guaranteed cap. Effort is Medium or Low only. */
  trainerBudgetUsd: z.number().positive().max(2).default(0.03),
  trainerTimeoutMs: z.number().int().min(1_000).max(10 * 60_000).default(2 * 60_000),
  trainerEffort: z.enum(['medium', 'low']).default('medium'),
  trainerMaxSuccessful: z.number().int().min(1).max(50).default(10),
  /** Counts every request that reached Claude (including failures/cancellations) so retries cannot bypass the limit. */
  trainerMaxAttempts: z.number().int().min(1).max(200).default(15),
}).strict().refine((c) => c.trainerMaxAttempts >= c.trainerMaxSuccessful, { message: 'trainerMaxAttempts must be >= trainerMaxSuccessful', path: ['trainerMaxAttempts'] });

export type AppConfig = z.infer<typeof schema>;

/** Reads data/config.json if present. Model and effort are fixed by policy and cannot be configured. */
export function loadConfig(dataDir?: string, overrides: Partial<AppConfig> = {}): AppConfig {
  let file: unknown = {};
  const path = dataDir ? join(dataDir, 'config.json') : '';
  if (path && existsSync(path)) {
    try { file = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`${path} is not valid JSON: ${(e as Error).message}`); }
  }
  const r = schema.safeParse({ ...(file as object), ...overrides });
  if (!r.success) throw new Error(`Invalid config${path ? ` (${path})` : ''}: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}
