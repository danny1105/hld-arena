import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { questions, type Question } from '../content/questions';
import { buildApp } from '../src/server/app';
import type { ProviderOutput, ReviewProvider } from '../src/review/provider';
import type { TrainerProvider } from '../src/trainer/provider';
import type { ProgressReport } from '../src/shared/progress';
import { cleanupDirs, doc, el, pngBytes, slimTrainer, tmp, validReport } from './fixtures';

const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()!.close(); cleanupDirs(); });

const byTitle = (t: string) => questions.find((q) => q.title === t)!;
const URL_SHORTENER = byTitle('URL Shortener');
const CHAT = byTitle('Chat Application');
const out = (): ProviderOutput => ({ report: validReport(), usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.01, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true });
let reviewCalls = 0, trainerCalls = 0;
const reviewer: ReviewProvider = { review: async () => (reviewCalls++, out()) };
const trainer: TrainerProvider = { run: async (i) => (trainerCalls++, { report: slimTrainer(i.action, i.topic ?? 'Idempotency'), usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.01, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true }) };

async function start(opts: { dataDir?: string; pool?: readonly Question[]; rng?: () => number } = {}) {
  const app = await buildApp({ provider: reviewer, trainerProvider: trainer, rng: () => 0, ...opts });
  apps.push(app);
  return app;
}
const j = (r: { json(): unknown }) => r.json() as any;
const create = (app: FastifyInstance, payload?: object) => app.inject({ method: 'POST', url: '/api/interviews', payload });
const draw = (app: FastifyInstance, id: string, elements: object[], elapsedMs = 1000) =>
  app.inject({ method: 'PUT', url: `/api/interviews/${id}`, payload: { elements, appState: {}, files: {}, elapsedMs } });
const submit = async (app: FastifyInstance, id: string, elements: object[]) =>
  j(await app.inject({ method: 'POST', url: `/api/interviews/${id}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc(elements), elapsedMs: 1000 } })).id as string;
const review = async (app: FastifyInstance, submissionId: string) => {
  const r = j(await app.inject({ method: 'POST', url: `/api/submissions/${submissionId}/review`, payload: {} }));
  await app.reviews.idle();
  return r.review.id as string;
};
const progress = async (app: FastifyInstance) => j(await app.inject({ url: '/api/progress' })) as ProgressReport;
const interviews = async (app: FastifyInstance) => j(await app.inject({ url: '/api/interviews' })) as { id: string; title: string; status: string }[];
const active = async (app: FastifyInstance) => j(await app.inject({ url: '/api/interviews/active' })).interview as { id: string; title: string; elements: object[]; elapsedMs: number } | null;

describe('browsing the question bank', () => {
  it('lists the whole active bank with display fields and creates no session', async () => {
    const app = await start();
    const list = j(await app.inject({ url: '/api/questions' })) as Question[];
    expect(list).toHaveLength(questions.length);
    expect(list[0]).toEqual({ id: URL_SHORTENER.id, title: 'URL Shortener', category: 'Web Services', difficulty: 'easy', tracks: URL_SHORTENER.tracks });
    expect(await interviews(app)).toEqual([]);
    expect(await active(app)).toBeNull();
    expect((await progress(app)).overview.totalAttempts).toBe(0);
  });

  it('lists only the injected bank, so retired questions are never offered', async () => {
    const app = await start({ pool: questions.filter((q) => q.id !== URL_SHORTENER.id) });
    const ids = (j(await app.inject({ url: '/api/questions' })) as Question[]).map((q) => q.id);
    expect(ids).not.toContain(URL_SHORTENER.id);
  });
});

describe('POST /api/interviews with questionId', () => {
  it('starts exactly the requested question without invoking random selection', async () => {
    let rngCalls = 0;
    const app = await start({ rng: () => (rngCalls++, 0) });
    const iv = j(await create(app, { questionId: URL_SHORTENER.id }));
    expect(iv.title).toBe('URL Shortener');
    expect(rngCalls).toBe(0);
    expect((await active(app))!.id).toBe(iv.id);
  });

  it('works for any question regardless of track, and every bank question can be started', async () => {
    const app = await start();
    for (const q of questions) expect(j(await create(app, { questionId: q.id })).title).toBe(q.title);
    expect((await interviews(app))).toHaveLength(questions.length);
  });

  it('rejects unknown and malformed ids without touching the current session or falling back to random', async () => {
    const app = await start();
    const first = j(await create(app, { questionId: CHAT.id }));
    for (const [questionId, status] of [['no-such-question', 404], ['', 400], ['   ', 400], [42, 400], [null, 400], [{ id: 'x' }, 400]] as const) {
      const res = await create(app, { questionId });
      expect(res.statusCode, JSON.stringify(questionId)).toBe(status);
    }
    expect((await create(app, { questionId: 'URL SHORTENER' })).statusCode).toBe(404); // ids are exact, not fuzzy
    expect((await active(app))!.id).toBe(first.id);
    expect(await interviews(app)).toHaveLength(1);
  });

  it('rejects a retired question even though its earlier sessions are still stored', async () => {
    const dataDir = tmp();
    const app1 = await start({ dataDir });
    const old = j(await create(app1, { questionId: URL_SHORTENER.id }));
    await draw(app1, old.id, [el('a')]);
    await app1.close(); apps.pop();
    const app2 = await start({ dataDir, pool: questions.filter((q) => q.id !== URL_SHORTENER.id) });
    const res = await create(app2, { questionId: URL_SHORTENER.id });
    expect(res.statusCode).toBe(404);
    expect(j(res).error).toMatch(/unknown or retired/i);
    expect((await active(app2))!.id).toBe(old.id); // untouched
    expect((await progress(app2)).retired.map((q) => q.id)).toEqual([URL_SHORTENER.id]);
  });

  it('reads only the id: client-supplied metadata is ignored', async () => {
    const app = await start();
    const iv = j(await create(app, { questionId: URL_SHORTENER.id, title: 'Hacked', difficulty: 'hard', category: 'Evil' }));
    expect(iv.title).toBe('URL Shortener');
    const row = (await progress(app)).questions.find((q) => q.id === URL_SHORTENER.id)!;
    expect(row).toMatchObject({ title: 'URL Shortener', difficulty: 'easy', category: 'Web Services' });
  });

  it('refuses an ambiguous request that carries both questionId and tracks', async () => {
    const app = await start();
    expect((await create(app, { questionId: CHAT.id, tracks: ['hft'] })).statusCode).toBe(400);
    expect(await interviews(app)).toEqual([]);
  });
});

describe('random selection is preserved', () => {
  it('still honours track filters and the no-repeat rotation, unaffected by explicit starts in between', async () => {
    const pool = questions.filter((q) => q.tracks.includes('hft'));
    const app = await start({ pool });
    const seen: string[] = [];
    for (let i = 0; i < pool.length; i++) {
      seen.push(j(await create(app, { tracks: ['hft'] })).title);
      await create(app, { questionId: pool[0]!.id }); // targeted practice must not consume or reset the rotation
    }
    expect(new Set(seen).size).toBe(pool.length);
    expect(seen.every((t) => byTitle(t).tracks.includes('hft'))).toBe(true);
  });
  it('no body and empty tracks still draw from the whole bank', async () => {
    const app = await start();
    expect((await create(app)).statusCode).toBe(200);
    expect((await create(app, { tracks: [] })).statusCode).toBe(200);
    expect((await create(app, { tracks: ['faang'] })).statusCode).toBe(400);
  });
});

describe('switching questions keeps the previous design intact', () => {
  it('archives the previous session with its drawing, and a late autosave still lands only on its own session', async () => {
    const app = await start();
    const chat = j(await create(app, { questionId: CHAT.id }));
    await draw(app, chat.id, [el('a'), el('b')], 5000);
    const next = j(await create(app, { questionId: URL_SHORTENER.id }));
    expect(next.id).not.toBe(chat.id);
    expect(next.elements.every((e: { customData?: { source?: string } }) => e.customData?.source === 'arena')).toBe(true); // only the Arena block, no candidate work
    expect(next.elapsedMs).toBe(0);
    expect(next.title).toBe('URL Shortener');
    // A save that was still in flight for the old session arrives after the switch.
    expect((await draw(app, chat.id, [el('a'), el('b'), el('c')], 7000)).statusCode).toBe(200);
    const now = await active(app);
    expect(now).toMatchObject({ id: next.id, title: 'URL Shortener', elapsedMs: 0 });
    expect(now!.elements).toEqual(next.elements); // the old session's late save did not touch the new canvas
    const all = await interviews(app);
    expect(all.find((i) => i.id === chat.id)).toMatchObject({ status: 'archived', title: 'Chat Application', elapsedMs: 7000 });
    expect(all.filter((i) => i.status === 'active').map((i) => i.id)).toEqual([next.id]);
  });

  it('keeps submissions, evaluations and trainer history with their original session', async () => {
    const app = await start();
    const chat = j(await create(app, { questionId: CHAT.id }));
    await draw(app, chat.id, [el('a'), el('b')]);
    await app.inject({ method: 'POST', url: `/api/interviews/${chat.id}/trainer/authorize` });
    const sub = await submit(app, chat.id, [el('a'), el('b')]);
    await review(app, sub);
    const next = j(await create(app, { questionId: URL_SHORTENER.id }));
    const old = j(await app.inject({ url: `/api/interviews/${chat.id}/review` })).review;
    expect(old).toMatchObject({ status: 'COMPLETED', submissionId: sub });
    expect(j(await app.inject({ url: `/api/interviews/${next.id}/review` })).review).toBeNull();
    expect(j(await app.inject({ url: `/api/interviews/${chat.id}/trainer` })).authorized).toBe(true);
    expect(j(await app.inject({ url: `/api/interviews/${next.id}/trainer` })).authorized).toBe(false);
    // A submission cannot be made against the new, empty session using the old design's id, and the old one is still there.
    expect((await app.inject({ url: `/api/submissions/${sub}/design.png` })).statusCode).toBe(200);
    const p = await progress(app);
    expect(p.questions.find((q) => q.id === CHAT.id)).toMatchObject({ status: 'completed', attempts: 1, evaluations: 1 });
    expect(p.questions.find((q) => q.id === URL_SHORTENER.id)).toMatchObject({ status: 'unattempted', attempts: 0 });
  });

  it('a saved design survives a restart and the new session starts clean', async () => {
    const dataDir = tmp();
    const a = await start({ dataDir });
    const chat = j(await create(a, { questionId: CHAT.id }));
    await draw(a, chat.id, [el('a')]);
    j(await create(a, { questionId: URL_SHORTENER.id }));
    await a.close(); apps.pop();
    const b = await start({ dataDir });
    expect((await active(b))!.title).toBe('URL Shortener');
    expect((await interviews(b)).map((i) => i.title).sort()).toEqual(['Chat Application', 'URL Shortener']);
  });
});

describe('attempt semantics and progress counts', () => {
  it('browsing, selecting and starting an empty session never counts as an attempt', async () => {
    const app = await start();
    await app.inject({ url: '/api/questions' });
    await create(app, { questionId: URL_SHORTENER.id });
    const p = await progress(app);
    expect(p.overview).toMatchObject({ totalAttempts: 0, attemptedQuestions: 0, completedQuestions: 0 });
  });

  it('a retry of a completed question is a separate attempt; unique completed counts do not inflate', async () => {
    const app = await start();
    const attempt = async (ids: string[]) => {
      const iv = j(await create(app, { questionId: URL_SHORTENER.id }));
      const els = ids.map((i) => el(i));
      await draw(app, iv.id, els);
      const sub = await submit(app, iv.id, els);
      const reviewId = await review(app, sub);
      return { iv, sub, reviewId };
    };
    const first = await attempt(['a', 'b']);
    const second = await attempt(['c', 'd']);
    const third = await attempt(['e', 'f']);
    expect(new Set([first.iv.id, second.iv.id, third.iv.id]).size).toBe(3);
    const p = await progress(app);
    const row = p.questions.find((q) => q.id === URL_SHORTENER.id)!;
    expect(row).toMatchObject({ status: 'completed', attempts: 3, evaluations: 3 });
    expect(row.attemptHistory.map((a) => a.id)).toEqual([first.iv.id, second.iv.id, third.iv.id]);
    expect(row.attemptHistory[0]!.evaluations.map((e) => e.id)).toEqual([first.reviewId]); // earlier evaluation untouched
    expect(p.overview).toMatchObject({ completedQuestions: 1, attemptedQuestions: 1, totalAttempts: 3, totalEvaluations: 3 });
    expect(reviewCalls).toBeGreaterThanOrEqual(3);
  });

  it('starting a question outside the usual track does not change the metrics definitions', async () => {
    const app = await start();
    const hft = byTitle('Market Data Feed Distribution');
    const iv = j(await create(app, { questionId: hft.id }));
    await draw(app, iv.id, [el('a')]);
    const p = await progress(app);
    expect(p.questions.find((q) => q.id === hft.id)).toMatchObject({ status: 'attempted', attempts: 1 });
    expect(p.overview).toMatchObject({ attemptedQuestions: 1, completedQuestions: 0, totalQuestions: questions.length });
  });
});
