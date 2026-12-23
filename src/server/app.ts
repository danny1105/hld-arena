import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inTracks, isTrack, questions, TRACKS, validateQuestions, type Question } from '../../content/questions.js';
import { createSelector, type Rng, type Selector } from './selector.js';
import { computeProgress } from '../shared/progress.js';
import { buildProblemBlock } from '../shared/problemBlock.js';
import { openDb, type SceneData } from './db.js';
import { submit, SubmitError } from './submission.js';
import { ensureMirror } from './mirror.js';
import { loadConfig, type AppConfig } from './config.js';
import { createReviewService, ReviewHttpError } from './reviews.js';
import { assistanceSnapshot, createTrainerService } from './trainer.js';
import { createClaudeTrainerProvider, type TrainerProvider } from '../trainer/provider.js';
import { createClaudeCliProvider } from '../review/claude.js';
import type { ReviewProvider } from '../review/provider.js';

export interface AppOptions {
  rng?: Rng; pool?: readonly Question[]; staticDir?: string;
  /** Directory for arena.db and submissions/. Omit for an in-memory database (tests). */
  dataDir?: string;
  /** Review provider; defaults to the real Claude CLI. Tests inject a mock. */
  provider?: ReviewProvider;
  /** Trainer provider; defaults to the real Claude CLI. Tests inject a mock. */
  trainerProvider?: TrainerProvider;
  config?: Partial<AppConfig>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parseScene(body: unknown): (SceneData & { elapsedMs: number }) | string {
  if (!isObj(body)) return 'body must be an object';
  const { elements, appState, files, elapsedMs } = body;
  if (!Array.isArray(elements) || !elements.every((e) => isObj(e) && typeof e.id === 'string' && typeof e.type === 'string')) return 'invalid elements';
  if (!isObj(appState)) return 'invalid appState';
  if (!isObj(files)) return 'invalid files';
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) return 'invalid elapsedMs';
  return { elements, appState, files, elapsedMs };
}

export async function buildApp(opts: AppOptions = {}): Promise<FastifyInstance> {
  const pool = validateQuestions(opts.pool ?? questions);
  // One no-repeat selector per track filter, so switching tracks does not disturb another filter's rotation.
  const selectors = new Map<string, Selector>();
  const pickQuestion = (tracks?: string[]): Question => {
    const key = [...(tracks ?? [])].sort().join(',');
    let sel = selectors.get(key);
    if (!sel) {
      const subset = inTracks(pool, tracks);
      if (subset.length === 0) throw new ReviewHttpError(400, 'No questions match the selected tracks.');
      sel = createSelector(subset, opts.rng);
      selectors.set(key, sel);
    }
    return sel.next();
  };
  const parseTracks = (body: unknown): string[] | undefined => {
    const t = isObj(body) ? body.tracks : undefined;
    if (t === undefined || t === null) return undefined;
    if (!Array.isArray(t) || !t.every(isTrack)) throw new ReviewHttpError(400, `tracks must be a list of: ${TRACKS.map((x) => x.id).join(', ')}`);
    return t;
  };
  /**
   * Explicit selection by stable id, validated against the authoritative bank (retired ids are not in it).
   * Never falls back to random selection; only the id is read from the request, never client-supplied metadata.
   */
  const parseQuestionId = (body: unknown): string | undefined => {
    const id = isObj(body) ? body.questionId : undefined;
    if (id === undefined) return undefined;
    if (typeof id !== 'string' || !id.trim()) throw new ReviewHttpError(400, 'questionId must be a non-empty string');
    return id;
  };
  const findQuestion = (id: string): Question => {
    const q = pool.find((x) => x.id === id);
    if (!q) throw new ReviewHttpError(404, `Unknown or retired question: ${id}`);
    return q;
  };
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const db = openDb(opts.dataDir ? join(opts.dataDir, 'arena.db') : ':memory:');
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 * 1024 });
  const config = loadConfig(opts.dataDir, opts.config);
  const reviews = createReviewService({
    db, config,
    provider: opts.provider ?? createClaudeCliProvider({ bin: config.claudeBin }),
  });
  const trainer = createTrainerService({
    db, config,
    provider: opts.trainerProvider ?? createClaudeTrainerProvider({ bin: config.claudeBin }),
  });
  app.addHook('onClose', async () => { await trainer.shutdown(); await reviews.shutdown(); db.close(); });
  app.decorate('reviews', reviews);
  app.decorate('trainer', trainer);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ReviewHttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    return reply.send(err);
  });

  app.get('/api/health', async () => ({ ok: true, app: 'hld-arena' }));
  app.post('/api/questions/next', async () => ({ title: pickQuestion().title }));
  // Read-only: derived from existing sessions and reviews on every request; never calls Claude.
  app.get('/api/progress', async () => computeProgress(db.progressRecords(), pool));
  // Read-only catalogue of the active bank for the question selector; browsing it never creates a session.
  app.get('/api/questions', async () => pool.map(({ id, title, category, difficulty, tracks }) => ({ id, title, category, difficulty, tracks })));
  app.get('/api/tracks', async () => TRACKS.map((t) => ({ ...t, count: inTracks(pool, [t.id]).length })));

  const view = (iv: NonNullable<ReturnType<typeof db.getActive>>) => ({
    id: iv.id, title: iv.title, elapsedMs: iv.elapsedMs, updatedAt: iv.updatedAt,
    elements: iv.elements, appState: iv.appState, files: iv.files,
  });

  app.get('/api/interviews', async () => db.listInterviews());
  app.get('/api/interviews/active', async () => {
    const iv = db.getActive();
    return { interview: iv ? view(iv) : null };
  });
  // One session-creation path: `{ questionId }` starts exactly that question; otherwise a random pick (optionally within `tracks`).
  app.post('/api/interviews', async (req) => {
    const questionId = parseQuestionId(req.body);
    if (questionId !== undefined && isObj(req.body) && req.body.tracks !== undefined && req.body.tracks !== null) {
      throw new ReviewHttpError(400, 'Send either questionId or tracks, not both.');
    }
    const q = questionId !== undefined ? findQuestion(questionId) : pickQuestion(parseTracks(req.body));
    // The new session starts with the Arena problem statement on its canvas; the bank's text is copied, so later bank edits never rewrite it.
    return view(db.startInterview(randomUUID(), q, new Date().toISOString(), { elements: buildProblemBlock(q, randomUUID), problemStatement: q.problem }));
  });

  app.put<{ Params: { id: string } }>('/api/interviews/:id', async (req, reply) => {
    const s = parseScene(req.body);
    if (typeof s === 'string') return reply.code(400).send({ error: s });
    const now = new Date().toISOString();
    if (!db.saveScene(req.params.id, s, s.elapsedMs, now)) return reply.code(404).send({ error: 'interview not found' });
    return { savedAt: now };
  });

  app.post<{ Params: { id: string } }>('/api/interviews/:id/submit', async (req, reply) => {
    const b = req.body;
    if (!isObj(b) || typeof b.png !== 'string' || typeof b.excalidraw !== 'string') return reply.code(400).send({ error: 'png and excalidraw are required' });
    if (b.elapsedMs !== undefined && (typeof b.elapsedMs !== 'number' || !Number.isFinite(b.elapsedMs) || b.elapsedMs < 0)) return reply.code(400).send({ error: 'invalid elapsedMs' });
    try {
      const r = submit(db, req.params.id, b.png, b.excalidraw, randomUUID(), new Date().toISOString(), b.elapsedMs === undefined ? undefined : Math.round(b.elapsedMs), assistanceSnapshot(db, req.params.id));
      let dir: string | undefined;
      if (opts.dataDir) {
        // Also repairs a missing/damaged mirror when the same drawing is submitted again.
        try { dir = ensureMirror(opts.dataDir, db.getSubmission(r.id)!); } catch { /* DB copy is authoritative */ }
      }
      return { ...r, dir };
    } catch (e) {
      if (e instanceof SubmitError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });

  app.get<{ Params: { id: string; file: string } }>('/api/submissions/:id/:file', async (req, reply) => {
    const s = db.getSubmission(req.params.id);
    const types: Record<string, [string, string | Uint8Array | undefined]> = {
      'design.png': ['image/png', s?.png], 'design.excalidraw': ['application/json', s?.excalidraw],
      'context.json': ['application/json', s?.context], 'metadata.json': ['application/json', s?.metadata],
    };
    const hit = types[req.params.file];
    if (!s || !hit || hit[1] === undefined) return reply.code(404).send({ error: 'not found' });
    return reply.type(hit[0]).send(typeof hit[1] === 'string' ? hit[1] : Buffer.from(hit[1]));
  });

  // ---- AI review: only POST .../review can invoke Claude, and only when no equivalent review exists ----
  app.post<{ Params: { id: string }; Body: { retry?: boolean } | undefined }>('/api/submissions/:id/review', async (req) => {
    const retry = isObj(req.body) && req.body.retry === true;
    const sub = db.getSubmission(req.params.id);
    if (sub && opts.dataDir) { try { ensureMirror(opts.dataDir, sub); } catch { /* optional */ } }
    // A final review never overlaps a trainer request: stop it and confirm the process ended first.
    await trainer.quiesce();
    return reviews.start(req.params.id, { retry });
  });

  // ---- AI trainer: every Claude call is an explicit POST to .../trainer/request ----
  app.get<{ Params: { id: string } }>('/api/interviews/:id/trainer', async (req) => trainer.state(req.params.id));
  app.post<{ Params: { id: string } }>('/api/interviews/:id/trainer/authorize', async (req) => { trainer.setAuthorized(req.params.id, true); return trainer.state(req.params.id); });
  app.delete<{ Params: { id: string } }>('/api/interviews/:id/trainer/authorize', async (req) => { trainer.setAuthorized(req.params.id, false); return trainer.state(req.params.id); });
  app.post<{ Params: { id: string } }>('/api/interviews/:id/trainer/request', async (req) => trainer.start(req.params.id, req.body));
  app.get<{ Params: { id: string } }>('/api/trainer/:id', async (req, reply) => trainer.get(req.params.id) ?? reply.code(404).send({ error: 'trainer request not found' }));
  app.post<{ Params: { id: string } }>('/api/trainer/:id/cancel', async (req) => trainer.cancel(req.params.id));
  app.get<{ Params: { id: string } }>('/api/reviews/:id', async (req, reply) => {
    const r = reviews.get(req.params.id);
    return r ?? reply.code(404).send({ error: 'review not found' });
  });
  app.post<{ Params: { id: string } }>('/api/reviews/:id/cancel', async (req) => reviews.cancel(req.params.id));
  app.get<{ Params: { id: string } }>('/api/interviews/:id/review', async (req) => {
    const r = db.latestReviewForInterview(req.params.id);
    return { review: r ? reviews.get(r.id) : null };
  });

  if (opts.staticDir && existsSync(opts.staticDir)) {
    await app.register(fastifyStatic, { root: opts.staticDir });
  }
  return app;
}

declare module 'fastify' { interface FastifyInstance { reviews: ReturnType<typeof createReviewService>; trainer: ReturnType<typeof createTrainerService> } }
