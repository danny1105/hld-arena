import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app';
import { ProviderError, type ProviderContext, type ProviderOutput, type ReviewInput, type ReviewProvider } from '../src/review/provider';
import { cleanupDirs, doc, el, pngBytes, tmp, validReport } from './fixtures';

const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()!.close(); cleanupDirs(); });

const okOut = (): ProviderOutput => ({ report: validReport(), usage: null, costUsd: 0.01, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true });
class Mock implements ReviewProvider {
  calls: { input: ReviewInput; ctx: ProviderContext }[] = [];
  constructor(public impl: (i: ReviewInput, c: ProviderContext) => Promise<ProviderOutput> = async () => okOut()) {}
  review(input: ReviewInput, ctx: ProviderContext) { this.calls.push({ input, ctx }); return this.impl(input, ctx); }
}
const hang: Mock['impl'] = (_i, ctx) => new Promise((_r, rej) => ctx.signal.addEventListener('abort', () => rej(new ProviderError('ABORTED', 'aborted'))));
const body = (r: { json(): unknown }) => r.json() as any;

async function setup(mock: Mock, dataDir = tmp()) {
  const app = await buildApp({ dataDir, provider: mock }); apps.push(app);
  const iv = body(await app.inject({ method: 'POST', url: '/api/interviews' }));
  return { app, mock, dataDir, iv };
}
const put = (app: FastifyInstance, id: string, elements: object[], elapsedMs: number) =>
  app.inject({ method: 'PUT', url: `/api/interviews/${id}`, payload: { elements, appState: {}, files: {}, elapsedMs } });
const submit = async (app: FastifyInstance, id: string, elements: object[], elapsedMs?: number) =>
  body(await app.inject({ method: 'POST', url: `/api/interviews/${id}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc(elements), elapsedMs } }));
const review = (app: FastifyInstance, sid: string, retry = false) => app.inject({ method: 'POST', url: `/api/submissions/${sid}/review`, payload: { retry } });
const meta = async (app: FastifyInstance, sid: string) => body(await app.inject({ url: `/api/submissions/${sid}/metadata.json` }));

describe('submission duration', () => {
  it('stores the frozen client duration with the submission and excludes review processing time', async () => {
    const { app, mock, iv } = await setup(new Mock(hang));
    await put(app, iv.id, [el('a')], 90_000);
    const sub = await submit(app, iv.id, [el('a')], 90_000);
    expect((await meta(app, sub.id)).elapsedMs).toBe(90_000);
    const started = body(await review(app, sub.id));
    await new Promise((r) => setTimeout(r, 30)); // review "processing time" passes
    expect(mock.calls[0]!.input.elapsedMs).toBe(90_000);
    // the interview row keeps the frozen duration (timer stays paused) and the immutable metadata never changes
    const active = body(await app.inject({ url: '/api/interviews/active' })).interview;
    expect(active.elapsedMs).toBe(90_000);
    expect((await meta(app, sub.id)).elapsedMs).toBe(90_000);
    await app.inject({ method: 'POST', url: `/api/reviews/${started.review.id}/cancel` });
  });
  it('rejects an invalid captured duration', async () => {
    const { app, iv } = await setup(new Mock());
    for (const elapsedMs of [-1, 'x']) {
      const r = await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc([el('a')]), elapsedMs } });
      expect(r.statusCode).toBe(400);
    }
  });
});

describe('execution lock lifecycle', () => {
  it('rejects a second review while one runs, and releases the lock on cancellation', async () => {
    const { app, iv } = await setup(new Mock(hang));
    const a = await submit(app, iv.id, [el('a')], 1000);
    const b = await submit(app, iv.id, [el('a'), el('b')], 1000);
    const r1 = body(await review(app, a.id));
    expect((await review(app, b.id)).statusCode).toBe(409);
    expect((await review(app, a.id)).statusCode).toBe(200); // same submission: returns the running review, no new call
    await app.inject({ method: 'POST', url: `/api/reviews/${r1.review.id}/cancel` });
    await app.reviews.idle();
    expect(body(await app.inject({ url: `/api/reviews/${r1.review.id}` })).status).toBe('CANCELLED');
    expect((await review(app, b.id)).statusCode).toBe(200); // lock released
  });
  it('releases the lock on failure; retry is explicit and never automatic', async () => {
    let n = 0;
    const mock = new Mock(async () => { if (n++ === 0) throw new ProviderError('CLI_ERROR', 'boom'); return okOut(); });
    const { app, iv } = await setup(mock);
    const a = await submit(app, iv.id, [el('a')], 1000);
    const r1 = body(await review(app, a.id));
    await app.reviews.idle();
    expect(body(await app.inject({ url: `/api/reviews/${r1.review.id}` }))).toMatchObject({ status: 'FAILED', canRetry: true });
    const b = await submit(app, iv.id, [el('a'), el('b')], 1000);
    expect((await review(app, b.id)).statusCode).toBe(200); // another review can run: lock released
    await app.reviews.idle();
    expect(mock.calls).toHaveLength(2);
    expect(body(await review(app, a.id)).started).toBe(false); // failed review is not retried without retry:true
    expect(mock.calls).toHaveLength(2);
  });
});

describe('refresh and recovery', () => {
  it('a refresh during an active review sees the frozen duration and RUNNING review, and starts no new call', async () => {
    const { app, mock, iv } = await setup(new Mock(hang));
    await put(app, iv.id, [el('a')], 42_000);
    const sub = await submit(app, iv.id, [el('a')], 42_000);
    const started = body(await review(app, sub.id));
    // "refresh": the browser re-reads state only
    const active = body(await app.inject({ url: '/api/interviews/active' })).interview;
    const latest = body(await app.inject({ url: `/api/interviews/${iv.id}/review` })).review;
    expect(active).toMatchObject({ id: iv.id, elapsedMs: 42_000 });
    expect(latest).toMatchObject({ id: started.review.id, status: expect.stringMatching(/PENDING|RUNNING/) });
    await app.inject({ url: `/api/reviews/${latest.id}` });
    expect(mock.calls).toHaveLength(1);
    await app.inject({ method: 'POST', url: `/api/reviews/${latest.id}/cancel` });
  });
  it('after an app restart the unfinished review is INTERRUPTED (lock released) and not retried', async () => {
    const dir = tmp();
    const first = await setup(new Mock(hang), dir);
    const sub = await submit(first.app, first.iv.id, [el('a')], 5000);
    const r = body(await review(first.app, sub.id));
    const mock2 = new Mock();
    const second = await buildApp({ dataDir: dir, provider: mock2 }); apps.push(second);
    expect(body(await second.inject({ url: `/api/interviews/${first.iv.id}/review` })).review).toMatchObject({ id: r.review.id, status: 'INTERRUPTED' });
    expect(body(await second.inject({ url: '/api/interviews/active' })).interview.elapsedMs).toBe(0);
    expect(mock2.calls).toHaveLength(0);
  });
});

describe('Improve Design', () => {
  it('keeps earlier submissions and reports; a changed drawing is a new submission, an unchanged one reuses its report', async () => {
    const { app, mock, iv } = await setup(new Mock());
    const a = await submit(app, iv.id, [el('a')], 1000);
    const ra = body(await review(app, a.id)); await app.reviews.idle();
    expect(mock.calls).toHaveLength(1);

    // user improves the design and reviews again
    const b = await submit(app, iv.id, [el('a'), el('b')], 2000);
    expect(b.id).not.toBe(a.id);
    expect(b.duplicate).toBe(false);
    const rb = body(await review(app, b.id)); await app.reviews.idle();
    expect(rb.review.id).not.toBe(ra.review.id);
    expect(mock.calls).toHaveLength(2);

    // the original submission and its report are untouched
    expect((await meta(app, a.id)).elapsedMs).toBe(1000);
    expect(body(await app.inject({ url: `/api/reviews/${ra.review.id}` })).status).toBe('COMPLETED');
    expect((await app.inject({ url: `/api/submissions/${a.id}/design.excalidraw` })).statusCode).toBe(200);

    // unchanged drawing: existing submission + existing report, no Claude call
    const again = await submit(app, iv.id, [el('a'), el('b')], 9999);
    expect(again).toMatchObject({ duplicate: true, id: b.id });
    expect(body(await review(app, again.id))).toMatchObject({ started: false, review: { id: rb.review.id, status: 'COMPLETED' } });
    expect(mock.calls).toHaveLength(2);
  });
});

describe('report artifacts', () => {
  it('the reviewed submission serves its original PNG and editable scene, unchanged by later edits and without AI calls', async () => {
    const { app, mock, iv } = await setup(new Mock());
    const png = pngBytes(70, 50);
    const sent = JSON.stringify({ type: 'excalidraw', version: 2, elements: [el('a')], files: {} });
    const sub = body(await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/submit`, payload: { png: png.toString('base64'), excalidraw: sent, elapsedMs: 1 } }));
    const rv = body(await review(app, sub.id)); await app.reviews.idle();
    await put(app, iv.id, [el('a'), el('zzz')], 999); // editor moves on
    const img = await app.inject({ url: `/api/submissions/${rv.review.submissionId}/design.png` });
    expect(img.headers['content-type']).toContain('image/png');
    expect(Buffer.compare(img.rawPayload, png)).toBe(0);
    expect((await app.inject({ url: `/api/submissions/${rv.review.submissionId}/design.excalidraw` })).payload).toBe(sent);
    expect(mock.calls).toHaveLength(1);
  });
});
