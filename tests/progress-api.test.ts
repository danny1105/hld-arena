import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { questions, type Question } from '../content/questions';
import { buildApp } from '../src/server/app';
import { ProviderError, type ProviderOutput, type ReviewProvider } from '../src/review/provider';
import type { TrainerProvider } from '../src/trainer/provider';
import type { ProgressReport } from '../src/shared/progress';
import { cleanupDirs, doc, el, pngBytes, slimTrainer, tmp, validReport } from './fixtures';

const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()!.close(); cleanupDirs(); });

const POOL: Question[] = questions.slice(0, 3);
const okOut = (scores: Record<string, number | null> = {}): ProviderOutput => ({
  report: validReport({}, scores), usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.01, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true,
});
class Reviewer implements ReviewProvider {
  calls = 0;
  constructor(public impl: () => Promise<ProviderOutput> = async () => okOut()) {}
  review() { this.calls++; return this.impl(); }
}
let trainerCalls = 0;
const trainerMock: TrainerProvider = { run: async (i) => (trainerCalls++, { report: slimTrainer(i.action, i.topic ?? 'Idempotency'), usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.01, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true }) };

async function start(dataDir: string, reviewer = new Reviewer(), pool: readonly Question[] = POOL) {
  const app = await buildApp({ dataDir, provider: reviewer, trainerProvider: trainerMock, pool, rng: () => 0 });
  apps.push(app);
  return { app, reviewer };
}
const body = (r: { json(): unknown }) => r.json() as any;
const progress = async (app: FastifyInstance) => body(await app.inject({ url: '/api/progress' })) as ProgressReport;
const newIv = async (app: FastifyInstance, tracks?: string[]) => body(await app.inject({ method: 'POST', url: '/api/interviews', payload: tracks ? { tracks } : undefined })) as { id: string; title: string };
const draw = (app: FastifyInstance, id: string, elements: object[]) =>
  app.inject({ method: 'PUT', url: `/api/interviews/${id}`, payload: { elements, appState: {}, files: {}, elapsedMs: 1000 } });
const submit = async (app: FastifyInstance, id: string, elements: object[]) =>
  body(await app.inject({ method: 'POST', url: `/api/interviews/${id}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc(elements), elapsedMs: 1000 } })) as { id: string };
const review = async (app: FastifyInstance, submissionId: string, retry = false) => {
  const res = body(await app.inject({ method: 'POST', url: `/api/submissions/${submissionId}/review`, payload: { retry } }));
  await app.reviews.idle();
  return res.review.id as string;
};
const find = (p: ProgressReport, title: string) => p.questions.find((q) => q.title === title)!;

describe('GET /api/progress', () => {
  it('reports an empty history and does not count an opened question', async () => {
    const { app } = await start(tmp());
    await newIv(app); // selecting a question creates an empty design session
    const p = await progress(app);
    expect(p.overview).toMatchObject({ totalQuestions: 3, attemptedQuestions: 0, completedQuestions: 0, totalAttempts: 0, completionPct: 0, avgLatestScore: null });
    expect(p.questions.every((q) => q.status === 'unattempted')).toBe(true);
  });

  it('treats a drawing as an attempt only once it has content, and ignores deleted elements', async () => {
    const { app } = await start(tmp());
    const iv = await newIv(app);
    await draw(app, iv.id, []);
    expect((await progress(app)).overview.totalAttempts).toBe(0);
    await draw(app, iv.id, [el('a', { isDeleted: true })]);
    expect((await progress(app)).overview.totalAttempts).toBe(0);
    await draw(app, iv.id, [el('a')]);
    const p = await progress(app);
    expect(find(p, iv.title)).toMatchObject({ status: 'attempted', attempts: 1, latestScore: null });
    expect(p.overview).toMatchObject({ attemptedQuestions: 1, completedQuestions: 0, totalAttempts: 1 });
  });

  it('shows a successful evaluation, never calls Claude, and does not duplicate on refresh', async () => {
    const { app, reviewer } = await start(tmp());
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a'), el('b')]);
    const sub = await submit(app, iv.id, [el('a'), el('b')]);
    const reviewId = await review(app, sub.id);
    expect(reviewer.calls).toBe(1);
    const p1 = await progress(app), p2 = await progress(app);
    expect(p2).toEqual(p1);
    expect(reviewer.calls).toBe(1);
    const q = find(p1, iv.title);
    expect(q).toMatchObject({ status: 'completed', attempts: 1, evaluations: 1, basisRubric: 'staff.v1', improvement: null });
    expect(q.latestScore).toBeGreaterThan(0);
    expect(q.bestScore).toBe(q.latestScore);
    const e = q.attemptHistory[0]!.evaluations[0]!;
    expect(e).toMatchObject({ id: reviewId, submissionId: sub.id, assistance: 'independent', comparable: true });
    expect(e.summary).toBe('Reasonable design');
    expect(e.dimensions).toHaveLength(9);
    expect(p1.overview).toMatchObject({ completedQuestions: 1, totalAttempts: 1, independentAttempts: 1, assistedAttempts: 0, remainingQuestions: 2 });
  });

  it('does not count failed reviews, and a successful retry completes the question once', async () => {
    let fail = true;
    const reviewer = new Reviewer(async () => { if (fail) throw new ProviderError('CLI_FAILED', 'boom'); return okOut(); });
    const { app } = await start(tmp(), reviewer);
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a')]);
    const sub = await submit(app, iv.id, [el('a')]);
    await review(app, sub.id);
    let q = find(await progress(app), iv.title);
    expect(q).toMatchObject({ status: 'attempted', evaluations: 0, latestScore: null, bestScore: null }); // not completed, no fake zero
    fail = false;
    await review(app, sub.id, true);
    const p = await progress(app);
    q = find(p, iv.title);
    expect(q).toMatchObject({ status: 'completed', attempts: 1, evaluations: 1 });
    expect(p.overview).toMatchObject({ completedQuestions: 1, totalAttempts: 1, totalEvaluations: 1 });
  });

  it('keeps a completed question completed when a later retry fails', async () => {
    let fail = false;
    const reviewer = new Reviewer(async () => { if (fail) throw new ProviderError('CLI_FAILED', 'boom'); return okOut(); });
    const { app } = await start(tmp(), reviewer);
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a')]);
    const a = await submit(app, iv.id, [el('a')]);
    await review(app, a.id);
    const before = find(await progress(app), iv.title);
    fail = true;
    await draw(app, iv.id, [el('a'), el('b')]);
    const b = await submit(app, iv.id, [el('a'), el('b')]); // a revision of the same attempt
    await review(app, b.id);
    const after = find(await progress(app), iv.title);
    expect(after).toMatchObject({ status: 'completed', attempts: 1, evaluations: 1, latestScore: before.latestScore });
  });

  it('keeps revisions in one attempt and repeated sessions as separate attempts, preserving every evaluation', async () => {
    const { app } = await start(tmp(), new Reviewer(), [POOL[0]!]); // one question, so a new session is the same question
    const first = await newIv(app);
    await draw(app, first.id, [el('a')]);
    await review(app, (await submit(app, first.id, [el('a')])).id);
    await draw(app, first.id, [el('a'), el('b')]);
    await review(app, (await submit(app, first.id, [el('a'), el('b')])).id); // revision, same session
    const second = await newIv(app); // archives the first
    expect(second.id).not.toBe(first.id);
    await draw(app, second.id, [el('c')]);
    await review(app, (await submit(app, second.id, [el('c')])).id);
    const p = await progress(app);
    const q = p.questions[0]!;
    expect(q).toMatchObject({ status: 'completed', attempts: 2, evaluations: 3, comparableAttempts: 2 });
    expect(q.attemptHistory.map((a) => [a.number, a.submissionCount, a.evaluations.length])).toEqual([[1, 2, 2], [2, 1, 1]]);
    expect(p.overview).toMatchObject({ completedQuestions: 1, totalAttempts: 2, totalEvaluations: 3 });
  });

  it('marks attempts that used the trainer as assisted', async () => {
    const { app } = await start(tmp());
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a')]);
    await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/trainer/authorize` });
    const r = await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/trainer/request`, payload: { action: 'hint', elements: [el('a')], files: {}, elapsedMs: 5000, png: pngBytes().toString('base64') } });
    expect(r.statusCode).toBe(200);
    await app.trainer.idle();
    const sub = await submit(app, iv.id, [el('a')]);
    await review(app, sub.id);
    const p = await progress(app);
    const e = find(p, iv.title).attemptHistory[0]!;
    expect(e.assistance).toBe('assisted');
    expect(e.evaluations[0]).toMatchObject({ assistance: 'assisted' });
    expect(p.overview).toMatchObject({ assistedAttempts: 1, independentAttempts: 0 });
  });

  it('survives a restart with identical results', async () => {
    const dir = tmp();
    let { app } = await start(dir);
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a')]);
    await review(app, (await submit(app, iv.id, [el('a')])).id);
    const before = await progress(app);
    await apps.pop()!.close();
    ({ app } = await start(dir));
    expect(await progress(app)).toEqual(before);
  });

  it('reflects a larger question bank automatically and keeps history for removed questions', async () => {
    const dir = tmp();
    let { app } = await start(dir, new Reviewer(), POOL.slice(0, 1));
    const iv = await newIv(app);
    await draw(app, iv.id, [el('a')]);
    await review(app, (await submit(app, iv.id, [el('a')])).id);
    await apps.pop()!.close();

    ({ app } = await start(dir, new Reviewer(), POOL)); // bank grew from 1 to 3
    let p = await progress(app);
    expect(p.overview).toMatchObject({ totalQuestions: 3, completedQuestions: 1, unattemptedQuestions: 2, completionPct: 33.3, retiredQuestions: 0 });
    expect(find(p, iv.title).status).toBe('completed');
    await apps.pop()!.close();

    ({ app } = await start(dir, new Reviewer(), POOL.slice(1))); // the evaluated question left the bank
    p = await progress(app);
    expect(p.overview).toMatchObject({ totalQuestions: 2, completedQuestions: 0, totalAttempts: 1, attemptsOnRetiredQuestions: 1, retiredQuestions: 1, totalEvaluations: 1 });
    expect(p.retired[0]).toMatchObject({ id: POOL[0]!.id, title: POOL[0]!.title, inBank: false, status: 'completed' });
  });

  it('only ever reads: no Claude calls and no new rows', async () => {
    const { app, reviewer } = await start(tmp());
    for (let i = 0; i < 3; i++) await progress(app);
    expect(reviewer.calls).toBe(0);
    expect(body(await app.inject({ url: '/api/interviews' }))).toEqual([]);
  });
});

// ---- read-only guarantee against populated persistence, and invalid scores read from real rows ----------

const TABLES = ['questions', 'interviews', 'submissions', 'reviews', 'trainer_auth', 'trainer_interactions'] as const;
/** Every column of every row (blobs as hex), read through a separate connection. */
function snapshot(dataDir: string): Record<string, unknown[]> {
  const db = new DatabaseSync(join(dataDir, 'arena.db'));
  try {
    const out: Record<string, unknown[]> = {};
    for (const t of TABLES) {
      out[t] = db.prepare(`SELECT rowid AS _rowid, * FROM ${t} ORDER BY rowid`).all()
        .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v])));
    }
    return out;
  } finally { db.close(); }
}

describe('progress is read-only', () => {
  it('changes no stored record and calls no provider, against a populated database', async () => {
    const dir = tmp();
    let failNext = true;
    const reviewer = new Reviewer(async () => { if (failNext) { failNext = false; throw new ProviderError('CLI_FAILED', 'boom'); } return okOut(); });
    const { app } = await start(dir, reviewer);

    const a = await newIv(app);
    await draw(app, a.id, [el('a1')]);
    await app.inject({ method: 'POST', url: `/api/interviews/${a.id}/trainer/authorize` });
    await app.inject({ method: 'POST', url: `/api/interviews/${a.id}/trainer/request`, payload: { action: 'hint', elements: [el('a1')], files: {}, elapsedMs: 5000, png: pngBytes().toString('base64') } });
    await app.trainer.idle();
    const subA = await submit(app, a.id, [el('a1')]);
    await review(app, subA.id); // FAILED
    await review(app, subA.id, true); // COMPLETED
    const b = await newIv(app);
    await draw(app, b.id, [el('b1')]);
    await review(app, (await submit(app, b.id, [el('b1')])).id); // COMPLETED
    await newIv(app); // an empty, active session

    const before = snapshot(dir);
    // Not vacuous: every table the progress query reads from is populated, including a failed review and trainer activity.
    expect(before.interviews!.length).toBe(3);
    expect(before.submissions!.length).toBe(2);
    expect(before.reviews!.map((r: any) => r.status).sort()).toEqual(['COMPLETED', 'COMPLETED', 'FAILED']);
    expect(before.trainer_interactions!.length).toBeGreaterThanOrEqual(1);
    expect(before.trainer_auth!.length).toBe(1);
    expect(before.questions!.length).toBeGreaterThanOrEqual(2);
    const providerCalls = { reviewer: reviewer.calls, trainer: trainerCalls };

    const responses: ProgressReport[] = [];
    for (let i = 0; i < 4; i++) responses.push(await progress(app));
    await new Promise((r) => setTimeout(r, 20)); // any hidden timestamp update would now differ

    expect(snapshot(dir)).toEqual(before);
    expect({ reviewer: reviewer.calls, trainer: trainerCalls }).toEqual(providerCalls);
    expect(responses.every((x) => JSON.stringify(x) === JSON.stringify(responses[0]))).toBe(true);
    expect(responses[0]!.overview).toMatchObject({ completedQuestions: 2, totalAttempts: 2, totalEvaluations: 2, assistedAttempts: 1, independentAttempts: 1 });
  });
});

describe('invalid stored scores', () => {
  it('excludes them from progress, keeps them identifiable, and never rewrites the stored record', async () => {
    const dir = tmp();
    const { app } = await start(dir, new Reviewer(), [POOL[0]!]);
    const first = await newIv(app);
    await draw(app, first.id, [el('a')]);
    const good = await review(app, (await submit(app, first.id, [el('a')])).id);
    const second = await newIv(app);
    await draw(app, second.id, [el('b')]);
    const bad = await review(app, (await submit(app, second.id, [el('b')])).id);

    const db = new DatabaseSync(join(dir, 'arena.db'));
    db.prepare('UPDATE reviews SET score = 150 WHERE id = ?').run(bad); // simulate a damaged record (outside the application)
    const row = () => db.prepare('SELECT status, score, verdict FROM reviews WHERE id = ?').get(bad);
    const stored = row();

    const p = await progress(app);
    const q = p.questions[0]!;
    const goodScore = q.attemptHistory[0]!.evaluations[0]!.score;
    expect(q).toMatchObject({ status: 'completed', attempts: 2, evaluations: 1, invalidEvaluations: 1, latestScore: goodScore, bestScore: goodScore, improvement: null, independentImprovement: null });
    expect(q.attemptHistory[1]!.evaluations[0]).toMatchObject({ id: bad, valid: false, invalidReason: 'out-of-range', rawScore: 150, score: null });
    expect(q.attemptHistory[0]!.evaluations[0]).toMatchObject({ id: good, valid: true });
    expect(p.overview).toMatchObject({ completedQuestions: 1, totalEvaluations: 1, invalidEvaluations: 1, avgLatestScore: goodScore });
    expect(p.trend.map((t) => t.evaluationId)).toEqual([good]);
    expect(row()).toEqual(stored); // not repaired, deleted or clamped
    db.close();
  });
});
