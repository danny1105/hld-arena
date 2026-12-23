import { randomUUID } from 'node:crypto';
import { candidateElements, canonicalDrawing, extractContext, stableStringify, type RawElement } from '../shared/extract.js';
import { ProviderError } from '../review/provider.js';
import { ACTIONS, MAX_DEPTH, TRAINER_MODEL, TRAINER_PROMPT_VERSION, TRAINER_SCHEMA_VERSION, type TrainerAction } from '../trainer/policy.js';
import type { HintHistoryItem, TrainerProvider } from '../trainer/provider.js';
import { TrainerResponseError, validateTrainerResponse, type TrainerResponse } from '../trainer/schema.js';
import type { Db, TrainerRow } from './db.js';
import type { AppConfig } from './config.js';
import { pngProblem, ReviewHttpError } from './reviews.js';
import { sha256 } from './submission.js';

export const draftHashOf = (elements: readonly RawElement[], files: Record<string, unknown>) =>
  sha256(canonicalDrawing(elements, files, sha256));

type TrainerConfig = Pick<AppConfig, 'trainerBudgetUsd' | 'trainerTimeoutMs' | 'trainerEffort' | 'trainerMaxSuccessful' | 'trainerMaxAttempts'>;

export interface TrainerRequest { action: TrainerAction; elements: RawElement[]; files: Record<string, unknown>; elapsedMs: number; png?: string | null }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function trainerView(t: TrainerRow, currentHash?: string) {
  const resp = t.response as TrainerResponse | null;
  return {
    id: t.id, interviewId: t.interviewId, action: t.action, status: t.status, topic: t.topic ?? resp?.topic ?? null, depth: t.depth,
    createdAt: t.createdAt, startedAt: t.startedAt, completedAt: t.completedAt, elapsedMs: t.elapsedMs,
    response: resp, draftHash: t.draftHash,
    /** True when the saved drawing differs from the version this response analysed. */
    stale: currentHash !== undefined && currentHash !== t.draftHash,
    model: t.model, effort: t.effort, modelsReported: t.modelsReported, usage: t.usage,
    cost: { usd: t.costUsd, kind: t.costKind },
    error: t.errorCode ? { code: t.errorCode, message: t.errorMessage } : null,
    canRetry: t.status === 'FAILED' || t.status === 'INTERRUPTED' || t.status === 'CANCELLED',
  };
}
export type TrainerView = ReturnType<typeof trainerView>;

/** Snapshot of AI assistance for an interview at this moment (stored with a submission; never updated later). */
export function assistanceSnapshot(db: Db, interviewId: string) {
  const done = db.listTrainer(interviewId).filter((t) => t.status === 'COMPLETED');
  const hints = done.filter((t) => t.action !== 'direction');
  const depthDistribution: Record<string, number> = { '1': 0, '2': 0, '3': 0 };
  for (const h of hints) if (h.depth) depthDistribution[String(h.depth)] = (depthDistribution[String(h.depth)] ?? 0) + 1;
  const known = done.filter((t) => t.costUsd !== null);
  return {
    classification: done.length > 0 ? 'assisted' as const : 'independent' as const,
    hintsUsed: hints.length,
    totalInteractions: done.length,
    depthDistribution,
    topics: [...new Set(hints.map((h) => h.topic).filter((x): x is string => !!x))],
    costUsd: known.length ? Number(known.reduce((n, t) => n + (t.costUsd ?? 0), 0).toFixed(6)) : null,
    costKnownFor: known.length,
  };
}
export type Assistance = ReturnType<typeof assistanceSnapshot>;

export function createTrainerService(deps: { db: Db; provider: TrainerProvider; config: TrainerConfig }) {
  const { db, provider, config } = deps;
  const controllers = new Map<string, { ctl: AbortController; reason?: 'cancel' | 'timeout' | 'shutdown' }>();
  const runs = new Set<Promise<void>>();
  const iso = () => new Date().toISOString();

  db.markTrainerInterrupted(iso());

  const currentHint = (interviewId: string) =>
    [...db.listTrainer(interviewId)].reverse().find((t) => t.status === 'COMPLETED' && t.action !== 'direction') ?? null;

  const history = (interviewId: string): HintHistoryItem[] =>
    db.listTrainer(interviewId).filter((t) => t.status === 'COMPLETED' && t.response).map((t) => {
      const r = t.response as TrainerResponse;
      return { action: t.action, topic: r.topic, depth: t.depth, title: r.title, text: r.text };
    });

  async function run(t: TrainerRow, input: Parameters<TrainerProvider['run']>[0]) {
    const entry: { ctl: AbortController; reason?: 'cancel' | 'timeout' | 'shutdown' } = { ctl: new AbortController() };
    controllers.set(t.id, entry);
    const timer = setTimeout(() => { entry.reason ??= 'timeout'; entry.ctl.abort(); }, config.trainerTimeoutMs);
    const fail = (status: 'FAILED' | 'CANCELLED' | 'INTERRUPTED', code: string, message: string, extra: { costUsd?: number | null; usage?: unknown } = {}) =>
      db.finishTrainer(t.id, { status, completedAt: iso(), errorCode: code, errorMessage: message, usage: extra.usage ?? undefined, costUsd: extra.costUsd ?? null, costKind: extra.costUsd != null ? 'provider' : 'unknown' });
    try {
      db.markTrainerRunning(t.id, iso());
      let out;
      try {
        out = await provider.run(input, { signal: entry.ctl.signal, budgetUsd: config.trainerBudgetUsd, effort: config.trainerEffort });
      } catch (e) {
        if (entry.reason === 'shutdown') return void fail('INTERRUPTED', 'INTERRUPTED', 'The application shut down during this request. Usage may have been incurred.');
        if (entry.reason === 'cancel') return void fail('CANCELLED', 'CANCELLED', 'Cancelled. Usage already incurred cannot be reversed. Your drawing is unchanged.');
        if (entry.reason === 'timeout') return void fail('FAILED', 'TIMEOUT', `The request exceeded the ${Math.round(config.trainerTimeoutMs / 1000)}s timeout and was stopped. Usage may have been incurred.`);
        if (e instanceof ProviderError) return void fail('FAILED', e.code, e.message, e.extra);
        return void fail('FAILED', 'INTERNAL', e instanceof Error ? e.message : String(e));
      }
      const meta = { usage: out.usage ?? undefined, costUsd: out.costUsd, costKind: out.costUsd != null ? 'provider' as const : 'unknown' as const, modelsReported: out.modelsReported };
      try {
        const r = validateTrainerResponse(out.report, { action: t.action, depth: t.depth, topic: t.topic });
        // The server, not the model, decides whether deeper guidance exists.
        const response: TrainerResponse = { ...r, deeperAvailable: t.action !== 'direction' && (r.depth < MAX_DEPTH) };
        db.finishTrainer(t.id, { status: 'COMPLETED', completedAt: iso(), response, ...meta });
      } catch (e) {
        if (!(e instanceof TrainerResponseError)) throw e;
        db.finishTrainer(t.id, { status: 'FAILED', completedAt: iso(), errorCode: 'INVALID_OUTPUT', errorMessage: `${e.message}. Usage was incurred; retrying is manual.`, ...meta });
      }
    } catch (e) {
      fail('FAILED', 'INTERNAL', e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
      controllers.delete(t.id);
    }
  }

  const service = {
    setAuthorized(interviewId: string, on: boolean) {
      if (!db.getInterview(interviewId)) throw new ReviewHttpError(404, 'interview not found');
      db.setTrainerAuthorized(interviewId, on, iso());
    },

    /** Explicit, user-initiated only. Returns an existing equivalent interaction without calling Claude. */
    start(interviewId: string, req: unknown): { interaction: TrainerView; started: boolean; reused: boolean } {
      const iv = db.getInterview(interviewId);
      if (!iv) throw new ReviewHttpError(404, 'interview not found');
      if (!isObj(req) || !(ACTIONS as readonly string[]).includes(req.action as string)) throw new ReviewHttpError(400, 'invalid action');
      const { elements, files, elapsedMs } = req;
      if (!Array.isArray(elements) || !elements.every((e) => isObj(e) && typeof e.id === 'string' && typeof e.type === 'string')) throw new ReviewHttpError(400, 'invalid elements');
      if (!isObj(files)) throw new ReviewHttpError(400, 'invalid files');
      if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) throw new ReviewHttpError(400, 'invalid elapsedMs');
      const action = req.action as TrainerAction;
      const els = elements as RawElement[];

      if (!db.trainerAuthorized(interviewId)) throw new ReviewHttpError(403, 'Allow the trainer for this interview first. Hints may consume Claude usage.', { code: 'NOT_AUTHORIZED' });
      if (db.getActiveReview()) throw new ReviewHttpError(409, 'A final review is running; the trainer is unavailable until it finishes.', { code: 'REVIEW_RUNNING' });

      // "Empty" means no candidate work: the Arena problem statement on the canvas does not count as progress.
      const empty = candidateElements(els).length === 0;
      const hash = draftHashOf(els, files);
      let topic: string | null = null, depth: number | null = null, parentId: string | null = null;
      if (action === 'hint') depth = 1;
      if (action === 'deeper') {
        const cur = currentHint(interviewId);
        if (!cur) throw new ReviewHttpError(409, 'Get a hint first; a deeper hint continues the current topic.', { code: 'NO_HINT' });
        if ((cur.depth ?? 1) >= MAX_DEPTH) throw new ReviewHttpError(409, 'This topic is already at maximum depth.', { code: 'MAX_DEPTH' });
        topic = (cur.response as TrainerResponse).topic; depth = (cur.depth ?? 1) + 1; parentId = cur.id;
      }

      const key = sha256(stableStringify({ interviewId, action, hash, topic, depth, model: TRAINER_MODEL, effort: config.trainerEffort, prompt: TRAINER_PROMPT_VERSION, schema: TRAINER_SCHEMA_VERSION }));
      const live = db.findLiveTrainer(key);
      if (live) return { interaction: trainerView(live, hash), started: false, reused: true };

      if (db.activeTrainer()) throw new ReviewHttpError(409, 'A trainer request is already running.', { code: 'BUSY' });
      const all = db.listTrainer(interviewId);
      const completed = all.filter((t) => t.status === 'COMPLETED').length;
      const attempts = all.filter((t) => t.status !== 'PENDING').length;
      if (completed >= config.trainerMaxSuccessful) throw new ReviewHttpError(429, `Trainer limit reached (${config.trainerMaxSuccessful} responses per interview).`, { code: 'LIMIT_REACHED' });
      if (attempts >= config.trainerMaxAttempts) throw new ReviewHttpError(429, `Trainer attempt limit reached (${config.trainerMaxAttempts} requests per interview, including failed ones).`, { code: 'ATTEMPTS_REACHED' });

      let pngBase64: string | null = null;
      if (!empty) {
        if (typeof req.png !== 'string' || !req.png) throw new ReviewHttpError(400, 'An image of the current drawing is required for a non-empty canvas.', { code: 'IMAGE_REQUIRED' });
        const problem = pngProblem(Buffer.from(req.png, 'base64'));
        if (problem) throw new ReviewHttpError(422, problem.replace('design.png', 'The drawing image'), { code: 'IMAGE_INVALID' });
        pngBase64 = req.png;
      }

      const question = db.getQuestion(iv.questionId);
      if (!question) throw new ReviewHttpError(500, 'question missing');
      const id = randomUUID();
      try {
        db.insertTrainer({
          id, interviewId, action, dedupKey: key, draftHash: hash, topic, depth, parentId, elapsedMs, budgetUsd: config.trainerBudgetUsd,
          model: TRAINER_MODEL, effort: config.trainerEffort, promptVersion: TRAINER_PROMPT_VERSION, schemaVersion: TRAINER_SCHEMA_VERSION,
        }, iso());
      } catch { throw new ReviewHttpError(409, 'A trainer request is already running.', { code: 'BUSY' }); }

      const row = db.getTrainer(id)!;
      const input = {
        question: { id: question.id, title: question.title }, problemStatement: iv.problemStatement, action, topic, depth, pngBase64,
        contextJson: JSON.stringify(extractContext(els, { id: question.id, title: question.title }), null, 2),
        elapsedMs, history: history(interviewId),
      };
      const p = run(row, input).finally(() => runs.delete(p));
      runs.add(p);
      return { interaction: trainerView(row, hash), started: true, reused: false };
    },

    get(id: string): TrainerView | null {
      const t = db.getTrainer(id);
      if (!t) return null;
      const iv = db.getInterview(t.interviewId);
      return trainerView(t, iv ? draftHashOf(iv.elements as RawElement[], iv.files) : undefined);
    },

    /** Read-only state for the sidebar. Never calls Claude. */
    state(interviewId: string) {
      const iv = db.getInterview(interviewId);
      if (!iv) throw new ReviewHttpError(404, 'interview not found');
      const hash = draftHashOf(iv.elements as RawElement[], iv.files);
      const all = db.listTrainer(interviewId);
      const cur = currentHint(interviewId);
      const sum = (rows: { usd: number | null }[]) => ({ usd: rows.some((r) => r.usd !== null) ? Number(rows.reduce((n, r) => n + (r.usd ?? 0), 0).toFixed(6)) : null, unknown: rows.filter((r) => r.usd === null).length });
      return {
        authorized: db.trainerAuthorized(interviewId),
        interactions: all.map((t) => trainerView(t, hash)),
        current: cur ? { id: cur.id, topic: (cur.response as TrainerResponse).topic, depth: cur.depth ?? 1, deeperAvailable: (cur.depth ?? 1) < MAX_DEPTH } : null,
        counts: { successful: all.filter((t) => t.status === 'COMPLETED').length, hintsUsed: all.filter((t) => t.status === 'COMPLETED' && t.action !== 'direction').length, attempts: all.filter((t) => t.status !== 'PENDING').length },
        limits: { maxSuccessful: config.trainerMaxSuccessful, maxAttempts: config.trainerMaxAttempts, budgetUsd: config.trainerBudgetUsd, effort: config.trainerEffort, model: TRAINER_MODEL },
        usage: { trainer: sum(all.filter((t) => t.status !== 'PENDING' && t.status !== 'RUNNING').map((t) => ({ usd: t.costUsd }))), reviewer: sum(db.reviewerCosts(interviewId)) },
        assistance: assistanceSnapshot(db, interviewId),
      };
    },

    cancel(id: string): TrainerView {
      const t = db.getTrainer(id);
      if (!t) throw new ReviewHttpError(404, 'trainer request not found');
      const entry = controllers.get(id);
      if (!entry) throw new ReviewHttpError(409, `Request is ${t.status}; nothing to cancel.`);
      entry.reason ??= 'cancel';
      entry.ctl.abort();
      return trainerView(t);
    },

    /**
     * Aborts any running trainer request and waits until its child process has exited (the provider only
     * settles after the process closes). Throws if that cannot be confirmed, so a final review never overlaps it.
     */
    async quiesce(waitMs = 10_000): Promise<void> {
      const deadline = Date.now() + waitMs;
      while (runs.size > 0) {
        for (const e of controllers.values()) { e.reason ??= 'cancel'; e.ctl.abort(); }
        const left = deadline - Date.now();
        if (left <= 0) throw new ReviewHttpError(409, 'The trainer request could not be confirmed stopped. Wait a moment and try Submit & Review again.', { code: 'TRAINER_NOT_TERMINATED' });
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([Promise.allSettled([...runs]), new Promise((r) => { timer = setTimeout(r, left); })]);
        clearTimeout(timer);
      }
    },

    isActive: () => runs.size > 0,
    async shutdown() { for (const e of controllers.values()) { e.reason ??= 'shutdown'; e.ctl.abort(); } await Promise.allSettled([...runs]); },
    async idle() { await Promise.allSettled([...runs]); },
  };
  return service;
}
export type TrainerService = ReturnType<typeof createTrainerService>;
