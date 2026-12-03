import type { Report } from '../../review/schema';

export type { Report };
export type ReviewStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';

/** What GET /api/reviews/:id returns. `report` is the validated, stored report. */
export interface ReviewView {
  id: string; submissionId: string; status: ReviewStatus;
  model: string; effort: string; createdAt?: string; startedAt: string | null; completedAt: string | null; durationMs: number | null;
  score: number | null; verdict: string | null; report: Report | null;
  usage: { inputTokens?: number; outputTokens?: number; cacheCreationTokens?: number; cacheReadTokens?: number } | null;
  cost: { usd: number | null; kind: string }; modelsReported: string[]; restrictionsVerified: boolean | null;
  error: { code: string; message: string } | null; canRetry: boolean; budgetUsd: number; note: string;
}
