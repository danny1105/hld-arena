import type { Report } from './schema.js';

export interface ReviewInput {
  question: { id: string; title: string };
  /** Authoritative Arena-provided scenario for this session; null for sessions that predate problem statements. */
  problemStatement?: string | null;
  pngBase64: string;
  contextJson: string;
  elapsedMs: number;
}
export interface ProviderContext { signal: AbortSignal; budgetUsd: number }
export interface Usage { inputTokens?: number; outputTokens?: number; cacheCreationTokens?: number; cacheReadTokens?: number }

export interface ProviderOutput {
  /** Unvalidated; the caller validates with validateReport. */
  report: unknown;
  usage: Usage | null;
  /** Provider-reported cost only. null = unknown (never estimated or invented). */
  costUsd: number | null;
  modelsReported: string[];
  /** True when the CLI reported a tool/MCP inventory containing nothing unexpected (otherwise the run fails). */
  restrictionsVerified: boolean;
}

export interface ReviewProvider { review(input: ReviewInput, ctx: ProviderContext): Promise<ProviderOutput> }

export type ProviderErrorCode =
  | 'CAPABILITY' | 'NOT_FOUND' | 'SPAWN' | 'CLI_FAILED' | 'CLI_ERROR'
  | 'INVALID_OUTPUT' | 'MODEL_POLICY' | 'RESTRICTION_VIOLATION' | 'ABORTED';

export class ProviderError extends Error {
  constructor(public code: ProviderErrorCode, message: string, public extra: { costUsd?: number | null; usage?: Usage | null } = {}) {
    super(message);
  }
}
export type { Report };
