import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app';
import { verifySubmission } from '../src/server/reviews';
import { sha256 } from '../src/server/submission';
import { ProviderError, type ProviderContext, type ProviderOutput, type ReviewInput, type ReviewProvider } from '../src/review/provider';
import { cleanupDirs, doc, el, makeSubmission, pngBytes, tmp, validReport } from './fixtures';

const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()!.close(); cleanupDirs(); });

const okOut = (over: Partial<ProviderOutput> = {}): ProviderOutput => ({
  report: validReport(), usage: { inputTokens: 10, outputTokens: 5 }, costUsd: 0.05, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true, ...over,
});

class Mock implements ReviewProvider {
  calls: { input: ReviewInput; ctx: ProviderContext }[] = [];
  constructor(public impl: (input: ReviewInput, ctx: ProviderContext) => Promise<ProviderOutput> = async () => okOut()) {}
  review(input: ReviewInput, ctx: ProviderContext) { this.calls.push({ input, ctx }); return this.impl(input, ctx); }
}
const waitsForAbort = (): Mock['impl'] => (_i, ctx) => new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(new ProviderError('ABORTED', 'aborted'))));

async function setup(mock = new Mock(), dataDir = tmp(), config = {}) {
  const app = await buildApp({ dataDir, provider: mock, config, rng: () => 0 });
  apps.push(app);
  return { app, mock, dataDir };
}
const startReview = async (app: FastifyInstance, id: string, retry = false) =>
  app.inject({ method: 'POST', url: `/api/submissions/${id}/review`, payload: { retry } });
const idle = (app: FastifyInstance) => app.reviews.idle();
const body = (r: { json(): unknown }) => r.json() as any;

describe('review lifecycle', () => {
  it('runs the provider, validates, scores deterministically and persists the report', async () => {
    const { app, mock } = await setup();
    const sub = await makeSubmission(app);
    const res = await startReview(app, sub.id);
    expect(body(res).started).toBe(true);
    await idle(app);
    const rev = body(await app.inject({ url: `/api/reviews/${body(res).review.id}` }));
    expect(rev).toMatchObject({ status: 'COMPLETED', model: 'sonnet', effort: 'high', rubricVersion: 'staff.v1', promptVersion: 'reviewer.v1', verdict: 'Hire' });
    expect(rev.score).toBeGreaterThan(70);
    expect(rev.report.followUpQuestions).toHaveLength(5);
    expect(rev.cost).toEqual({ usd: 0.05, kind: 'provider' });
    expect(rev.durationMs).not.toBeNull();
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]!.ctx.budgetUsd).toBe(0.3);
    expect(mock.calls[0]!.input).toMatchObject({ question: { title: expect.any(String) }, elapsedMs: 600000 });
    expect(Buffer.from(mock.calls[0]!.input.pngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG');
  });

  it('honours the configured budget', async () => {
    const { app, mock } = await setup(new Mock(), tmp(), { reviewBudgetUsd: 0.12 });
    await startReview(app, (await makeSubmission(app)).id); await idle(app);
    expect(mock.calls[0]!.ctx.budgetUsd).toBe(0.12);
  });

  it('never re-invokes Claude for an equivalent completed or running review; reports are served from SQLite', async () => {
    const { app, mock } = await setup();
    const sub = await makeSubmission(app);
    const first = body(await startReview(app, sub.id));
    const dupWhileRunning = body(await startReview(app, sub.id));
    expect(dupWhileRunning).toMatchObject({ started: false, review: { id: first.review.id } });
    await idle(app);
    const again = body(await startReview(app, sub.id));
    expect(again).toMatchObject({ started: false, review: { id: first.review.id, status: 'COMPLETED' } });
    // refresh / lookups / re-submitting the identical drawing / exports never call Claude
    await app.inject({ url: `/api/reviews/${first.review.id}` });
    await app.inject({ url: `/api/interviews/${sub.interviewId}/review` });
    await app.inject({ method: 'PUT', url: `/api/interviews/${sub.interviewId}`, payload: { elements: [el('a'), el('b')], appState: {}, files: {}, elapsedMs: 1 } });
    const dupSub = await app.inject({ method: 'POST', url: `/api/interviews/${sub.interviewId}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc([el('a'), el('b')]) } });
    expect(body(dupSub)).toMatchObject({ duplicate: true, id: sub.id });
    expect(mock.calls).toHaveLength(1);
    expect(body(await app.inject({ url: `/api/interviews/${sub.interviewId}/review` })).review.id).toBe(first.review.id);
  });

  it('rejects a second concurrent review for a different submission', async () => {
    const { app } = await setup(new Mock(waitsForAbort()));
    const a = await makeSubmission(app, [el('a')]);
    const b = await makeSubmission(app, [el('b')]);
    const r1 = await startReview(app, a.id);
    expect(r1.statusCode).toBe(200);
    const r2 = await startReview(app, b.id);
    expect(r2.statusCode).toBe(409);
    expect(body(r2).activeReviewId).toBe(body(r1).review.id);
  });

  it('cancels a running review, kills via abort signal and keeps the submission', async () => {
    const mock = new Mock(waitsForAbort());
    const { app } = await setup(mock);
    const sub = await makeSubmission(app);
    const id = body(await startReview(app, sub.id)).review.id;
    const c = await app.inject({ method: 'POST', url: `/api/reviews/${id}/cancel` });
    expect(c.statusCode).toBe(200);
    await idle(app);
    const rev = body(await app.inject({ url: `/api/reviews/${id}` }));
    expect(rev).toMatchObject({ status: 'CANCELLED', canRetry: true, error: { code: 'CANCELLED' } });
    expect(mock.calls[0]!.ctx.signal.aborted).toBe(true);
    expect((await app.inject({ url: `/api/submissions/${sub.id}/design.png` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/reviews/${id}/cancel` })).statusCode).toBe(409);
  });

  it('times out, stops the provider and marks the review FAILED (explicit retry only)', async () => {
    const mock = new Mock(waitsForAbort());
    const { app } = await setup(mock, tmp(), { reviewTimeoutMs: 1000 });
    const sub = await makeSubmission(app);
    const id = body(await startReview(app, sub.id)).review.id;
    await idle(app);
    expect(mock.calls[0]!.ctx.signal.aborted).toBe(true);
    expect(body(await app.inject({ url: `/api/reviews/${id}` }))).toMatchObject({ status: 'FAILED', canRetry: true, error: { code: 'TIMEOUT' } });
    expect(body(await startReview(app, sub.id))).toMatchObject({ started: false });
    expect(mock.calls).toHaveLength(1);
  });

  it('retains failed output as FAILED, and only an explicit retry calls Claude again', async () => {
    let n = 0;
    const mock = new Mock(async () => { if (n++ === 0) throw new ProviderError('CLI_ERROR', 'budget hit', { costUsd: 0.31 }); return okOut(); });
    const { app } = await setup(mock);
    const sub = await makeSubmission(app);
    const first = body(await startReview(app, sub.id)).review.id;
    await idle(app);
    expect(body(await app.inject({ url: `/api/reviews/${first}` }))).toMatchObject({ status: 'FAILED', canRetry: true, cost: { usd: 0.31, kind: 'provider' }, error: { code: 'CLI_ERROR' } });
    // plain re-request returns the failure without calling Claude
    expect(body(await startReview(app, sub.id))).toMatchObject({ started: false, review: { id: first, status: 'FAILED' } });
    expect(mock.calls).toHaveLength(1);
    // explicit retry
    const retry = body(await startReview(app, sub.id, true));
    expect(retry.started).toBe(true);
    expect(retry.review.id).not.toBe(first);
    await idle(app);
    expect(body(await app.inject({ url: `/api/reviews/${retry.review.id}` })).status).toBe('COMPLETED');
    expect(mock.calls).toHaveLength(2);
  });

  it.each([
    ['invalid category score', () => validReport({}, { security: 9 })],
    ['malformed shape', () => ({ nope: true })],
    ['non-object', () => 'text'],
  ])('fails (without saving a report) on invalid provider output: %s', async (_n, mk) => {
    const { app } = await setup(new Mock(async () => okOut({ report: mk() })));
    const id = body(await startReview(app, (await makeSubmission(app)).id)).review.id;
    await idle(app);
    const rev = body(await app.inject({ url: `/api/reviews/${id}` }));
    expect(rev).toMatchObject({ status: 'FAILED', score: null, report: null, error: { code: 'INVALID_OUTPUT' }, cost: { usd: 0.05, kind: 'provider' } });
  });

  it('records unknown cost honestly', async () => {
    const { app } = await setup(new Mock(async () => okOut({ costUsd: null, usage: null })));
    const id = body(await startReview(app, (await makeSubmission(app)).id)).review.id;
    await idle(app);
    expect(body(await app.inject({ url: `/api/reviews/${id}` }))).toMatchObject({ status: 'COMPLETED', cost: { usd: null, kind: 'unknown' }, usage: null });
  });

  it('marks unfinished reviews INTERRUPTED on restart and never auto-retries them', async () => {
    const dir = tmp();
    const m1 = new Mock(waitsForAbort());
    const first = await buildApp({ dataDir: dir, provider: m1 });
    const sub = await makeSubmission(first);
    const id = body(await startReview(first, sub.id)).review.id;
    // simulate a crash: don't shut down gracefully, just reopen the same database
    const m2 = new Mock();
    const second = await buildApp({ dataDir: dir, provider: m2 });
    apps.push(second);
    const rev = body(await second.inject({ url: `/api/reviews/${id}` }));
    expect(rev).toMatchObject({ status: 'INTERRUPTED', canRetry: true, error: { code: 'INTERRUPTED' } });
    expect(m2.calls).toHaveLength(0);
    expect(body(await startReview(second, sub.id))).toMatchObject({ started: false, review: { id, status: 'INTERRUPTED' } });
    expect(m2.calls).toHaveLength(0);
    const retried = body(await startReview(second, sub.id, true));
    expect(retried.started).toBe(true);
    await idle(second);
    expect(m2.calls).toHaveLength(1);
    await first.close();
  });

  it('refuses to review an oversized image or unknown submission, without calling Claude', async () => {
    const { app, mock } = await setup();
    const huge = await makeSubmission(app, [el('z')], pngBytes(9000, 10));
    const r = await startReview(app, huge.id);
    expect(r.statusCode).toBe(422);
    expect(body(r).error).toMatch(/8000/);
    expect((await startReview(app, 'missing')).statusCode).toBe(404);
    expect(mock.calls).toHaveLength(0);
  });

  it('shutdown aborts the child and marks the review INTERRUPTED', async () => {
    const dir = tmp();
    const mock = new Mock(waitsForAbort());
    const app = await buildApp({ dataDir: dir, provider: mock });
    const sub = await makeSubmission(app);
    const id = body(await startReview(app, sub.id)).review.id;
    await app.close();
    expect(mock.calls[0]!.ctx.signal.aborted).toBe(true);
    const again = await buildApp({ dataDir: dir, provider: new Mock() });
    apps.push(again);
    expect(body(await again.inject({ url: `/api/reviews/${id}` })).status).toBe('INTERRUPTED');
  });
});

describe('mirror recovery', () => {
  it('rebuilds missing mirror files from the database without creating a new submission', async () => {
    const { app, dataDir } = await setup();
    const sub = await makeSubmission(app);
    const dir = join(dataDir, 'submissions', sub.id);
    const { chmodSync } = await import('node:fs');
    chmodSync(dir, 0o755);
    rmSync(join(dir, 'design.png')); rmSync(join(dir, 'context.json'));
    const again = body(await app.inject({ method: 'POST', url: `/api/interviews/${sub.interviewId}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc([el('a'), el('b')]) } }));
    expect(again).toMatchObject({ duplicate: true, id: sub.id });
    expect(existsSync(join(dir, 'design.png')) && existsSync(join(dir, 'context.json'))).toBe(true);
    // and via the review path
    chmodSync(dir, 0o755); rmSync(join(dir, 'metadata.json'));
    await startReview(app, sub.id); await idle(app);
    expect(existsSync(join(dir, 'metadata.json'))).toBe(true);
  });
});

describe('verifySubmission', () => {
  it('rejects a missing image, tampered artifacts and a context that does not match the scene', async () => {
    const { app } = await setup();
    const sub = await makeSubmission(app);
    const get = async (file: string) => (await app.inject({ url: `/api/submissions/${sub.id}/${file}` })).rawPayload;
    const good = {
      id: sub.id, interviewId: sub.interviewId, contentHash: sub.contentHash, createdAt: '', png: await get('design.png'),
      excalidraw: (await get('design.excalidraw')).toString(), context: (await get('context.json')).toString(), metadata: (await get('metadata.json')).toString(),
    };
    expect(verifySubmission(good).question.title).toBeTruthy();
    expect(() => verifySubmission({ ...good, png: Buffer.alloc(0) })).toThrow(/not a PNG/);
    expect(() => verifySubmission({ ...good, png: Buffer.concat([pngBytes(), Buffer.from('x')]) })).toThrow(/recorded hashes/);
    expect(() => verifySubmission({ ...good, context: '{}' })).toThrow(/recorded hashes/);
    const ctx = JSON.parse(good.context); ctx.counts = { rectangle: 99 };
    const meta = JSON.parse(good.metadata); meta.files['context.json'] = sha256(JSON.stringify(ctx, null, 2));
    expect(() => verifySubmission({ ...good, context: JSON.stringify(ctx, null, 2), metadata: JSON.stringify(meta) })).toThrow(/does not correspond/);
    expect(() => verifySubmission({ ...good, excalidraw: doc([]) })).toThrow(/no drawing|hashes/);
  });
});
