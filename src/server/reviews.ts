import { randomUUID } from 'node:crypto';
import { candidateElements, extractContext, stableStringify, type RawElement } from '../shared/extract.js';
import { ProviderError, type ReviewProvider } from '../review/provider.js';
import {
  REVIEW_EFFORT, REVIEW_MODEL, REVIEWER_PROMPT_VERSION, REVIEW_SCHEMA_VERSION, RUBRIC_VERSION,
} from '../review/rubric.js';
import { ReportError, validateReport } from '../review/schema.js';
import type { Db, ReviewRow, SubmissionRow } from './db.js';
import { sha256 } from './submission.js';
import type { AppConfig } from './config.js';

export class ReviewHttpError extends Error {
  constructor(public status: number, msg: string, public extra: Record<string, unknown> = {}) { super(msg); }
}

const MAX_PNG_BYTES = 5 * 1024 * 1024;
const MAX_PNG_DIM = 8000;

/** Returns a human-readable problem with a PNG buffer, or null if it is acceptable to send to Claude. */
export function pngProblem(png: Buffer): string | null {
  if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return 'design.png is missing or not a PNG';
  if (png.length > MAX_PNG_BYTES) return `design.png is ${(png.length / 1048576).toFixed(1)} MB; the limit is 5 MB. Zoom out or simplify the drawing and resubmit.`;
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (!w || !h) return 'design.png has no pixels';
  if (w > MAX_PNG_DIM || h > MAX_PNG_DIM) return `design.png is ${w}x${h}; the maximum is ${MAX_PNG_DIM}px per side`;
  return null;
}

/** Confirms the immutable submission is complete and internally consistent before any paid call. */
export function verifySubmission(s: SubmissionRow): { elapsedMs: number; question: { id: string; title: string }; problemStatement: string | null } {
  const bad = (m: string) => new ReviewHttpError(422, `Submission is not reviewable: ${m}`, { code: 'SUBMISSION_INVALID' });
  const png = Buffer.from(s.png);
  const problem = pngProblem(png);
  if (problem) throw bad(problem);

  let meta: { question?: { id?: string; title?: string }; problemStatement?: unknown; elapsedMs?: number; files?: Record<string, string> };
  let scene: { elements?: RawElement[] };
  try { meta = JSON.parse(s.metadata); scene = JSON.parse(s.excalidraw); } catch { throw bad('scene or metadata is not valid JSON'); }
  if (!Array.isArray(scene.elements) || candidateElements(scene.elements).length === 0) throw bad('design.excalidraw has no drawing');
  if (!meta.question?.id || !meta.question.title) throw bad('metadata has no question');
  const q = { id: meta.question.id, title: meta.question.title };

  const expect = meta.files ?? {};
  if (expect['design.png'] !== sha256(png) || expect['design.excalidraw'] !== sha256(s.excalidraw) || expect['context.json'] !== sha256(s.context)) {
    throw bad('stored artifacts do not match their recorded hashes');
  }
  // context must correspond to the scene it claims to describe
  if (JSON.stringify(extractContext(scene.elements, q), null, 2) !== s.context) throw bad('context.json does not correspond to design.excalidraw');
  // Stored with the submission when it was made; absent (null) for submissions that predate problem statements.
  const problemStatement = typeof meta.problemStatement === 'string' && meta.problemStatement.trim() ? meta.problemStatement : null;
  return { elapsedMs: typeof meta.elapsedMs === 'number' ? meta.elapsedMs : 0, question: q, problemStatement };
}

export const dedupKey = (contentHash: string) => sha256(stableStringify({
  contentHash, model: REVIEW_MODEL, effort: REVIEW_EFFORT,
  rubric: RUBRIC_VERSION, prompt: REVIEWER_PROMPT_VERSION, schema: REVIEW_SCHEMA_VERSION,
}));

export function reviewView(r: ReviewRow) {
  const dur = r.startedAt && r.completedAt ? Date.parse(r.completedAt) - Date.parse(r.startedAt) : null;
  return {
    id: r.id, submissionId: r.submissionId, status: r.status,
    model: r.model, effort: r.effort, promptVersion: r.promptVersion, rubricVersion: r.rubricVersion, schemaVersion: r.schemaVersion,
    budgetUsd: r.budgetUsd, createdAt: r.createdAt, startedAt: r.startedAt, completedAt: r.completedAt, durationMs: dur,
    score: r.score, verdict: r.verdict, report: r.report, usage: r.usage,
    cost: { usd: r.costUsd, kind: r.costKind }, modelsReported: r.modelsReported, restrictionsVerified: r.restrictionsVerified,
    error: r.errorCode ? { code: r.errorCode, message: r.errorMessage } : null,
    canRetry: r.status === 'FAILED' || r.status === 'INTERRUPTED' || r.status === 'CANCELLED',
    note: 'Verdicts are practice indicators, not predictions of real hiring decisions.',
  };
}

export type ReviewView = ReturnType<typeof reviewView>;

export function createReviewService(deps: { db: Db; provider: ReviewProvider; config: Pick<AppConfig, 'reviewBudgetUsd' | 'reviewTimeoutMs'> }) {
  const { db, provider, config } = deps;
  const controllers = new Map<string, { ctl: AbortController; reason?: 'cancel' | 'timeout' | 'shutdown' }>();
  const runs = new Set<Promise<void>>();
  const iso = () => new Date().toISOString();

  // Anything left unfinished by a previous process may have been billed: mark it, never auto-retry.
  db.markInterrupted(iso());

  async function run(review: ReviewRow, sub: SubmissionRow, elapsedMs: number, question: { id: string; title: string }, problemStatement: string | null) {
    const entry: { ctl: AbortController; reason?: 'cancel' | 'timeout' | 'shutdown' } = { ctl: new AbortController() };
    controllers.set(review.id, entry);
    const timer = setTimeout(() => { entry.reason ??= 'timeout'; entry.ctl.abort(); }, config.reviewTimeoutMs);
    const fail = (status: 'FAILED' | 'CANCELLED' | 'INTERRUPTED', code: string, message: string, extra: { costUsd?: number | null; usage?: unknown } = {}) =>
      db.finishReview(review.id, {
        status, completedAt: iso(), errorCode: code, errorMessage: message, usage: extra.usage ?? undefined,
        costUsd: extra.costUsd ?? null, costKind: extra.costUsd != null ? 'provider' : 'unknown',
      });
    try {
      db.markRunning(review.id, iso());
      let out;
      try {
        out = await provider.review(
          { question, problemStatement, pngBase64: Buffer.from(sub.png).toString('base64'), contextJson: sub.context, elapsedMs },
          { signal: entry.ctl.signal, budgetUsd: config.reviewBudgetUsd },
        );
      } catch (e) {
        if (entry.reason === 'shutdown') return void fail('INTERRUPTED', 'INTERRUPTED', 'The application shut down during this review. Usage may have been incurred.');
        if (entry.reason === 'cancel') return void fail('CANCELLED', 'CANCELLED', 'Cancelled by user. Usage already incurred cannot be reversed. Your drawing and submission are unchanged.');
        if (entry.reason === 'timeout') return void fail('FAILED', 'TIMEOUT', `The review exceeded the ${Math.round(config.reviewTimeoutMs / 1000)}s timeout and was stopped. Usage may have been incurred; retrying is manual.`);
        if (e instanceof ProviderError) return void fail('FAILED', e.code, e.message, e.extra);
        return void fail('FAILED', 'INTERNAL', e instanceof Error ? e.message : String(e));
      }
      const usage = out.usage ?? undefined;
      const meta = {
        usage, costUsd: out.costUsd, costKind: out.costUsd != null ? 'provider' as const : 'unknown' as const,
        modelsReported: out.modelsReported, restrictionsVerified: out.restrictionsVerified,
      };
      try {
        const v = validateReport(out.report);
        db.finishReview(review.id, { status: 'COMPLETED', completedAt: iso(), report: v.report, score: v.score, verdict: v.verdict, ...meta });
      } catch (e) {
        if (!(e instanceof ReportError)) throw e;
        db.finishReview(review.id, { status: 'FAILED', completedAt: iso(), errorCode: 'INVALID_OUTPUT', errorMessage: `${e.message}. Usage was incurred; retrying is manual.`, ...meta });
      }
    } catch (e) {
      fail('FAILED', 'INTERNAL', e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
      controllers.delete(review.id);
    }
  }

  return {
    /** Create-or-retrieve. Calls the provider only when a brand-new review row is created. */
    start(submissionId: string, opts: { retry?: boolean } = {}): { review: ReviewView; started: boolean } {
      const sub = db.getSubmission(submissionId);
      if (!sub) throw new ReviewHttpError(404, 'submission not found');
      const { elapsedMs, question, problemStatement } = verifySubmission(sub);
      const key = dedupKey(sub.contentHash);

      const live = db.findLiveReview(key);
      if (live) return { review: reviewView(live), started: false };
      const last = db.latestReviewForKey(key);
      if (last && !opts.retry) return { review: reviewView(last), started: false };

      const active = db.getActiveReview();
      if (active) throw new ReviewHttpError(409, 'Another review is already running. Wait for it to finish or cancel it.', { activeReviewId: active.id });

      const id = randomUUID();
      try {
        db.insertReview({
          id, submissionId, dedupKey: key, model: REVIEW_MODEL, effort: REVIEW_EFFORT, promptVersion: REVIEWER_PROMPT_VERSION,
          rubricVersion: RUBRIC_VERSION, schemaVersion: REVIEW_SCHEMA_VERSION, budgetUsd: config.reviewBudgetUsd,
        }, iso());
      } catch {
        throw new ReviewHttpError(409, 'Another review is already running or exists for this submission.');
      }
      const row = db.getReview(id)!;
      const p = run(row, sub, elapsedMs, question, problemStatement).finally(() => runs.delete(p));
      runs.add(p);
      return { review: reviewView(row), started: true };
    },

    get(id: string): ReviewView | null {
      const r = db.getReview(id);
      return r ? reviewView(r) : null;
    },

    cancel(id: string): ReviewView {
      const r = db.getReview(id);
      if (!r) throw new ReviewHttpError(404, 'review not found');
      const entry = controllers.get(id);
      if (!entry || (r.status !== 'RUNNING' && r.status !== 'PENDING')) throw new ReviewHttpError(409, `Review is ${r.status}; nothing to cancel.`);
      entry.reason ??= 'cancel';
      entry.ctl.abort(); // provider kills the child process; run() records CANCELLED
      return reviewView(r);
    },

    /** Stops children on app shutdown; unfinished reviews become INTERRUPTED. */
    async shutdown() {
      for (const e of controllers.values()) { e.reason ??= 'shutdown'; e.ctl.abort(); }
      await Promise.allSettled([...runs]);
    },

    /** Resolves when no review run is in flight (tests). */
    async idle() { await Promise.allSettled([...runs]); },
  };
}
export type ReviewService = ReturnType<typeof createReviewService>;
