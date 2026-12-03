import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app';
import { ProviderError, type ProviderOutput, type ReviewProvider } from '../src/review/provider';
import type { TrainerContext, TrainerInput, TrainerProvider } from '../src/trainer/provider';
import { cleanupDirs, doc, el, pngBytes, slimTrainer, tmp, validReport, validTrainer } from './fixtures';

const apps: FastifyInstance[] = [];
const releases: (() => void)[] = [];
afterEach(async () => { while (releases.length) releases.pop()!(); while (apps.length) await apps.pop()!.close(); cleanupDirs(); });

const out = (report: unknown, costUsd: number | null = 0.01): ProviderOutput => ({ report, usage: { inputTokens: 5, outputTokens: 3 }, costUsd, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true });
const auto = (i: TrainerInput) => slimTrainer(i.action, i.topic ?? 'Idempotency');

class TMock implements TrainerProvider {
  calls: { input: TrainerInput; ctx: TrainerContext; at: number }[] = [];
  constructor(public impl: (i: TrainerInput, c: TrainerContext) => Promise<ProviderOutput> = async (i) => out(auto(i))) {}
  run(input: TrainerInput, ctx: TrainerContext) { this.calls.push({ input, ctx, at: Date.now() }); return this.impl(input, ctx); }
}
const hang: TMock['impl'] = (_i, ctx) => new Promise((_r, rej) => ctx.signal.addEventListener('abort', () => rej(new ProviderError('ABORTED', 'aborted'))));
class RMock implements ReviewProvider { calls = 0; review() { this.calls++; return Promise.resolve(out(validReport(), 0.2)); } }

const body = (r: { json(): unknown }) => r.json() as any;
async function setup(mock = new TMock(), opts: { dataDir?: string; config?: object; review?: ReviewProvider } = {}) {
  const dataDir = opts.dataDir ?? tmp();
  const app = await buildApp({ dataDir, trainerProvider: mock, provider: opts.review ?? new RMock(), config: opts.config, rng: () => 0 });
  apps.push(app);
  const iv = body(await app.inject({ method: 'POST', url: '/api/interviews' }));
  return { app, mock, iv, dataDir };
}
const auth = (app: FastifyInstance, id: string) => app.inject({ method: 'POST', url: `/api/interviews/${id}/trainer/authorize` });
const state = async (app: FastifyInstance, id: string) => body(await app.inject({ url: `/api/interviews/${id}/trainer` }));
const request = (app: FastifyInstance, id: string, action: string, elements: object[] = [el('a')], over: object = {}) =>
  app.inject({ method: 'POST', url: `/api/interviews/${id}/trainer/request`, payload: { action, elements, files: {}, elapsedMs: 120_000, png: elements.length ? pngBytes().toString('base64') : null, ...over } });
const put = (app: FastifyInstance, id: string, elements: object[]) =>
  app.inject({ method: 'PUT', url: `/api/interviews/${id}`, payload: { elements, appState: {}, files: {}, elapsedMs: 1 } });
const submitTo = async (app: FastifyInstance, interviewId: string, elements: object[]) => {
  const r = body(await app.inject({ method: 'POST', url: `/api/interviews/${interviewId}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc(elements), elapsedMs: 1 } }));
  return { interviewId, ...r } as { interviewId: string; id: string };
};
const finish = async (app: FastifyInstance) => { await app.trainer.idle(); };

describe('visibility, authorization and explicit initiation', () => {
  it('reading trainer state and history never calls Claude', async () => {
    const { app, mock, iv } = await setup();
    for (let n = 0; n < 3; n++) await state(app, iv.id);
    await app.inject({ url: '/api/interviews/active' });
    await put(app, iv.id, [el('a')]);
    expect(mock.calls).toHaveLength(0);
    expect(await state(app, iv.id)).toMatchObject({ authorized: false, interactions: [], counts: { successful: 0, hintsUsed: 0, attempts: 0 }, current: null });
  });
  it('requires per-interview authorization, which can be revoked', async () => {
    const { app, mock, iv } = await setup();
    const denied = await request(app, iv.id, 'hint');
    expect(denied.statusCode).toBe(403);
    expect(body(denied).code).toBe('NOT_AUTHORIZED');
    expect(mock.calls).toHaveLength(0);
    expect((await state(app, iv.id)).authorized).toBe(false);
    await auth(app, iv.id);
    expect((await state(app, iv.id)).authorized).toBe(true);
    expect((await request(app, iv.id, 'hint')).statusCode).toBe(200); await finish(app);
    await app.inject({ method: 'DELETE', url: `/api/interviews/${iv.id}/trainer/authorize` });
    expect((await request(app, iv.id, 'direction')).statusCode).toBe(403);
    // authorization is per interview
    const other = body(await app.inject({ method: 'POST', url: '/api/interviews' }));
    expect((await request(app, other.id, 'hint')).statusCode).toBe(403);
  });
  it('rejects malformed requests without calling Claude', async () => {
    const { app, mock, iv } = await setup(); await auth(app, iv.id);
    for (const bad of [{ action: 'chat' }, { action: 'hint', elements: 'x', files: {}, elapsedMs: 1 }, { action: 'hint', elements: [], files: [], elapsedMs: 1 }, { action: 'hint', elements: [], files: {}, elapsedMs: -1 }]) {
      expect((await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/trainer/request`, payload: bad })).statusCode).toBe(400);
    }
    expect((await request(app, 'missing', 'hint')).statusCode).toBe(404);
    expect(mock.calls).toHaveLength(0);
  });
});

describe('hints, depth and topics', () => {
  it('hint starts at depth 1; deeper continues the SAME topic one level at a time up to 3', async () => {
    const mock = new TMock(async (i) => out(auto(i)));
    const { app, iv } = await setup(mock); await auth(app, iv.id);
    expect(body(await request(app, iv.id, 'hint')).started).toBe(true); await finish(app);
    expect(mock.calls[0]!.input).toMatchObject({ action: 'hint', depth: 1, topic: null });
    let st = await state(app, iv.id);
    expect(st.current).toMatchObject({ topic: 'Idempotency', depth: 1, deeperAvailable: true });

    await request(app, iv.id, 'deeper'); await finish(app);
    expect(mock.calls[1]!.input).toMatchObject({ action: 'deeper', depth: 2, topic: 'Idempotency' });
    await request(app, iv.id, 'deeper'); await finish(app);
    expect(mock.calls[2]!.input).toMatchObject({ depth: 3, topic: 'Idempotency' });
    st = await state(app, iv.id);
    expect(st.current).toMatchObject({ depth: 3, deeperAvailable: false });
    const r = await request(app, iv.id, 'deeper');
    expect(r.statusCode).toBe(409); expect(body(r).code).toBe('MAX_DEPTH');
    expect(mock.calls).toHaveLength(3); // never progresses automatically
  });
  it('deeper without a hint is rejected; progression never happens on its own', async () => {
    const { app, mock, iv } = await setup(); await auth(app, iv.id);
    const r = await request(app, iv.id, 'deeper');
    expect(r.statusCode).toBe(409); expect(body(r).code).toBe('NO_HINT');
    expect(mock.calls).toHaveLength(0);
  });
  it('check-my-direction is bounded, has no depth, and does not change the current hint topic', async () => {
    const { app, iv } = await setup(); await auth(app, iv.id);
    await request(app, iv.id, 'hint'); await finish(app);
    await request(app, iv.id, 'direction', [el('a'), el('b')]); await finish(app);
    const st = await state(app, iv.id);
    const dir = st.interactions[1];
    expect(dir).toMatchObject({ action: 'direction', depth: null, status: 'COMPLETED' });
    expect(dir.response.direction.assessment).toBe('reasonable');
    expect(JSON.stringify(dir.response)).not.toMatch(/score|verdict/i);
    expect(st.current).toMatchObject({ depth: 1, topic: 'Idempotency' });
  });
  it('an empty canvas still works and sends no image', async () => {
    const mock = new TMock(); const { app, iv } = await setup(mock); await auth(app, iv.id);
    expect((await request(app, iv.id, 'hint', [])).statusCode).toBe(200); await finish(app);
    expect(mock.calls[0]!.input.pngBase64).toBeNull();
    expect(JSON.parse(mock.calls[0]!.input.contextJson).components).toEqual([]);
  });
  it('a non-empty canvas requires an image and refuses oversized ones (no silent text-only)', async () => {
    const mock = new TMock(); const { app, iv } = await setup(mock); await auth(app, iv.id);
    const missing = await request(app, iv.id, 'hint', [el('a')], { png: null });
    expect(missing.statusCode).toBe(400); expect(body(missing).code).toBe('IMAGE_REQUIRED');
    const huge = await request(app, iv.id, 'hint', [el('a')], { png: pngBytes(9000, 10).toString('base64') });
    expect(huge.statusCode).toBe(422);
    expect(mock.calls).toHaveLength(0);
  });
  it('passes the structured context, interview duration, question and bounded history to the provider', async () => {
    const mock = new TMock(); const { app, iv } = await setup(mock); await auth(app, iv.id);
    await request(app, iv.id, 'hint', [el('a'), { id: 't', type: 'text', text: 'Gateway', containerId: 'a', x: 0, y: 0 }]); await finish(app);
    await request(app, iv.id, 'deeper', [el('a')]); await finish(app);
    const second = mock.calls[1]!.input;
    expect(second.elapsedMs).toBe(120_000);
    expect(second.question.title).toBeTruthy();
    expect(second.history).toHaveLength(1);
    expect(JSON.parse(mock.calls[0]!.input.contextJson).components[0].label).toBe('Gateway');
  });
});

describe('deduplication, limits and failures', () => {
  it('returns an equivalent completed or running interaction instead of calling Claude again', async () => {
    const mock = new TMock(hang); const { app, iv } = await setup(mock); await auth(app, iv.id);
    const a = body(await request(app, iv.id, 'hint'));
    const b = body(await request(app, iv.id, 'hint'));
    expect(b).toMatchObject({ started: false, reused: true, interaction: { id: a.interaction.id } });
    expect(mock.calls).toHaveLength(1);
    await app.inject({ method: 'POST', url: `/api/trainer/${a.interaction.id}/cancel` }); await finish(app);

    const m2 = new TMock(); const s2 = await setup(m2); await auth(s2.app, s2.iv.id);
    await request(s2.app, s2.iv.id, 'hint'); await finish(s2.app);
    expect(body(await request(s2.app, s2.iv.id, 'hint')).reused).toBe(true); // same drawing: no new call
    expect(m2.calls).toHaveLength(1);
    await request(s2.app, s2.iv.id, 'hint', [el('a'), el('b')]); await finish(s2.app); // changed drawing: new request
    expect(m2.calls).toHaveLength(2);
  });
  it('allows a single active request', async () => {
    const mock = new TMock(hang); const { app, iv } = await setup(mock); await auth(app, iv.id);
    await request(app, iv.id, 'hint');
    const r = await request(app, iv.id, 'direction', [el('x')]);
    expect(r.statusCode).toBe(409); expect(body(r).code).toBe('BUSY');
    expect(mock.calls).toHaveLength(1);
    await app.inject({ method: 'POST', url: `/api/trainer/${body(await app.inject({ url: `/api/interviews/${iv.id}/trainer` })).interactions[0].id}/cancel` }); await finish(app);
  });
  it('enforces the per-interview successful limit', async () => {
    const mock = new TMock(); const { app, iv } = await setup(mock, { config: { trainerMaxSuccessful: 2, trainerMaxAttempts: 5 } }); await auth(app, iv.id);
    for (const els of [[el('a')], [el('a'), el('b')]]) { expect((await request(app, iv.id, 'hint', els)).statusCode).toBe(200); await finish(app); }
    const r = await request(app, iv.id, 'hint', [el('c')]);
    expect(r.statusCode).toBe(429); expect(body(r).code).toBe('LIMIT_REACHED');
    expect(mock.calls).toHaveLength(2);
  });
  it('counts failed attempts separately so repeated failures cannot bypass limits; retry is explicit', async () => {
    const mock = new TMock(async () => { throw new ProviderError('CLI_ERROR', 'boom', { costUsd: 0.01 }); });
    const { app, iv } = await setup(mock, { config: { trainerMaxSuccessful: 2, trainerMaxAttempts: 2 } }); await auth(app, iv.id);
    const first = body(await request(app, iv.id, 'hint')); await finish(app);
    expect((await state(app, iv.id)).interactions[0]).toMatchObject({ status: 'FAILED', canRetry: true, error: { code: 'CLI_ERROR' }, cost: { usd: 0.01, kind: 'provider' } });
    expect(first.started).toBe(true);
    expect(mock.calls).toHaveLength(1); // nothing retried automatically
    expect(body(await request(app, iv.id, 'hint')).started).toBe(true); await finish(app); // explicit retry
    expect(mock.calls).toHaveLength(2);
    const r = await request(app, iv.id, 'hint');
    expect(r.statusCode).toBe(429); expect(body(r).code).toBe('ATTEMPTS_REACHED');
    expect((await state(app, iv.id)).counts).toMatchObject({ successful: 0, attempts: 2 });
  });
  it('rejects malformed provider output and wrong-topic deeper hints without storing a response', async () => {
    let n = 0;
    const mock = new TMock(async (i) => out(n++ === 0 ? auto(i) : { ...validTrainer('deeper', 2, 'Sharding') }));
    const { app, iv } = await setup(mock); await auth(app, iv.id);
    await request(app, iv.id, 'hint'); await finish(app);
    await request(app, iv.id, 'deeper'); await finish(app);
    const st = await state(app, iv.id);
    expect(st.interactions[1]).toMatchObject({ status: 'FAILED', response: null, error: { code: 'INVALID_OUTPUT' } });
    expect(st.current).toMatchObject({ depth: 1 });
  });
  it('times out and cancels cleanly, leaving the drawing untouched', async () => {
    const mock = new TMock(hang); const { app, iv } = await setup(mock, { config: { trainerTimeoutMs: 1000 } }); await auth(app, iv.id);
    await put(app, iv.id, [el('a')]);
    await request(app, iv.id, 'hint'); await finish(app);
    expect((await state(app, iv.id)).interactions[0]).toMatchObject({ status: 'FAILED', error: { code: 'TIMEOUT' } });
    const m2 = new TMock(hang); const s2 = await setup(m2); await auth(s2.app, s2.iv.id);
    await put(s2.app, s2.iv.id, [el('a')]);
    const id = body(await request(s2.app, s2.iv.id, 'direction')).interaction.id;
    expect((await s2.app.inject({ method: 'POST', url: `/api/trainer/${id}/cancel` })).statusCode).toBe(200); await finish(s2.app);
    expect((await state(s2.app, s2.iv.id)).interactions[0]).toMatchObject({ status: 'CANCELLED', canRetry: true });
    expect(body(await s2.app.inject({ url: '/api/interviews/active' })).interview.elements.map((e: any) => e.id)).toEqual(['a']);
    expect((await s2.app.inject({ method: 'POST', url: `/api/trainer/${id}/cancel` })).statusCode).toBe(409);
  });
  it('uses the configured effort, budget and cost metadata honestly', async () => {
    const mock = new TMock(async (i) => out(auto(i), null));
    const { app, iv } = await setup(mock, { config: { trainerEffort: 'low', trainerBudgetUsd: 0.05 } }); await auth(app, iv.id);
    await request(app, iv.id, 'hint'); await finish(app);
    expect(mock.calls[0]!.ctx).toMatchObject({ effort: 'low', budgetUsd: 0.05 });
    const st = await state(app, iv.id);
    expect(st.interactions[0]).toMatchObject({ model: 'sonnet', effort: 'low', cost: { usd: null, kind: 'unknown' } });
    expect(st.usage.trainer).toEqual({ usd: null, unknown: 1 });
  });
});

describe('persistence, restart and staleness', () => {
  it('restores hint history and authorization after restart without calling Claude; interrupted requests are not retried', async () => {
    const dir = tmp();
    const m1 = new TMock(); const a1 = await setup(m1, { dataDir: dir }); await auth(a1.app, a1.iv.id);
    await request(a1.app, a1.iv.id, 'hint'); await finish(a1.app);
    const m2 = new TMock(hang);
    await request(a1.app, a1.iv.id, 'direction', [el('a'), el('b')]);   // still the OLD app's provider (m1) -> completes
    await finish(a1.app);
    await a1.app.close(); apps.pop();

    const m3 = new TMock(); const a2 = await buildApp({ dataDir: dir, trainerProvider: m3, provider: new RMock() }); apps.push(a2);
    const st = await state(a2, a1.iv.id);
    expect(st.authorized).toBe(true);
    expect(st.interactions.map((i: any) => i.action)).toEqual(['hint', 'direction']);
    expect(st.counts.successful).toBe(2);
    expect(m3.calls).toHaveLength(0); void m2;

    // crash simulation: an unfinished request becomes INTERRUPTED on next start
    const dir2 = tmp();
    const h = new TMock(hang); const b1 = await setup(h, { dataDir: dir2 }); await auth(b1.app, b1.iv.id);
    const id = body(await request(b1.app, b1.iv.id, 'hint')).interaction.id;
    const m4 = new TMock(); const b2 = await buildApp({ dataDir: dir2, trainerProvider: m4, provider: new RMock() }); apps.push(b2);
    expect((await state(b2, b1.iv.id)).interactions[0]).toMatchObject({ id, status: 'INTERRUPTED', canRetry: true });
    expect(m4.calls).toHaveLength(0);
    await b1.app.trainer.shutdown();
  });
  it('flags a response as stale once the saved drawing differs from the analysed one', async () => {
    const { app, iv } = await setup(); await auth(app, iv.id);
    await put(app, iv.id, [el('a')]);
    await request(app, iv.id, 'hint', [el('a')]); await finish(app);
    expect((await state(app, iv.id)).interactions[0].stale).toBe(false);
    await put(app, iv.id, [el('a'), el('b')]);
    const st = await state(app, iv.id);
    expect(st.interactions[0].stale).toBe(true);
    expect(st.interactions[0].response.title).toBeTruthy(); // still accessible
    expect(st.interactions[0].draftHash).toMatch(/^[0-9a-f]{64}$/);
    await put(app, iv.id, [el('a', { version: 9 })]); // only version bookkeeping changed back to the same content
    expect((await state(app, iv.id)).interactions[0].stale).toBe(false);
  });
});

describe('trainer and final review never overlap', () => {
  it('Submit & Review stops a running trainer request and confirms termination before the review starts', async () => {
    const order: string[] = [];
    const tm = new TMock((_i, ctx) => new Promise((_r, rej) => ctx.signal.addEventListener('abort', () => setTimeout(() => { order.push('trainer-stopped'); rej(new ProviderError('ABORTED', 'a')); }, 30))));
    const rv: ReviewProvider = { review: () => { order.push('review-started'); return Promise.resolve(out(validReport(), 0.2)); } };
    const { app, iv } = await setup(tm, { review: rv }); await auth(app, iv.id);
    const sub = await submitTo(app, iv.id, [el('a')]);
    const tid = body(await request(app, sub.interviewId, 'hint')).interaction.id;
    const r = await app.inject({ method: 'POST', url: `/api/submissions/${sub.id}/review`, payload: {} });
    expect(r.statusCode).toBe(200);
    await app.reviews.idle();
    expect(order).toEqual(['trainer-stopped', 'review-started']);
    expect(body(await app.inject({ url: `/api/trainer/${tid}` })).status).toBe('CANCELLED');
    void iv;
  });
  it('blocks the final review with an actionable error if the trainer process cannot be confirmed stopped', async () => {
    let release!: () => void;
    const tm = new TMock(() => new Promise((res) => { release = () => res(out(validTrainer())); releases.push(release); })); // ignores abort
    const rm = new RMock();
    const { app, iv } = await setup(tm, { review: rm }); await auth(app, iv.id);
    const sub = await submitTo(app, iv.id, [el('a')]);
    await request(app, sub.interviewId, 'hint');
    await expect(app.trainer.quiesce(60)).rejects.toMatchObject({ status: 409, extra: { code: 'TRAINER_NOT_TERMINATED' } });
    expect(rm.calls).toBe(0);
    release(); await finish(app);
    expect((await app.inject({ method: 'POST', url: `/api/submissions/${sub.id}/review`, payload: {} })).statusCode).toBe(200);
    await app.reviews.idle();
    expect(rm.calls).toBe(1);
  });
  it('trainer requests are rejected while a final review runs', async () => {
    const rv: ReviewProvider = { review: (_i, ctx) => new Promise((_r, rej) => ctx.signal.addEventListener('abort', () => rej(new ProviderError('ABORTED', 'a')))) };
    const tm = new TMock();
    const { app, iv } = await setup(tm, { review: rv }); await auth(app, iv.id);
    const sub = await submitTo(app, iv.id, [el('a')]);
    const started = body(await app.inject({ method: 'POST', url: `/api/submissions/${sub.id}/review`, payload: {} }));
    const r = await request(app, sub.interviewId, 'hint');
    expect(r.statusCode).toBe(409); expect(body(r).code).toBe('REVIEW_RUNNING');
    expect(tm.calls).toHaveLength(0);
    await app.inject({ method: 'POST', url: `/api/reviews/${started.review.id}/cancel` }); await app.reviews.idle();
    expect((await request(app, sub.interviewId, 'hint')).statusCode).toBe(200); await finish(app); // released
  });
  it('final reviews still run through the review provider and keep their own cost total', async () => {
    const { app, iv } = await setup(); await auth(app, iv.id);
    const sub = await submitTo(app, iv.id, [el('a')]);
    await request(app, sub.interviewId, 'hint'); await finish(app);
    await app.inject({ method: 'POST', url: `/api/submissions/${sub.id}/review`, payload: {} }); await app.reviews.idle();
    const st = await state(app, sub.interviewId);
    expect(st.usage.trainer.usd).toBeCloseTo(0.01, 5);
    expect(st.usage.reviewer.usd).toBeCloseTo(0.2);
    void iv;
  });
});

describe('independent versus assisted attempts', () => {
  const meta = async (app: FastifyInstance, sid: string) => body(await app.inject({ url: `/api/submissions/${sid}/metadata.json` }));
  it('opening or authorizing the trainer does not make an attempt assisted', async () => {
    const { app, iv } = await setup(); await auth(app, iv.id); await state(app, iv.id);
    const sub = await submitTo(app, iv.id, [el('a')]);
    expect((await meta(app, sub.id)).assistance).toMatchObject({ classification: 'independent', hintsUsed: 0, totalInteractions: 0, topics: [], costUsd: null });
  });
  it('snapshots assistance at submission time and later interactions never change it', async () => {
    const { app, iv } = await setup(); await auth(app, iv.id);
    await request(app, iv.id, 'hint'); await finish(app); await request(app, iv.id, 'deeper'); await finish(app);
    const submit = async (elements: object[]) => body(await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc(elements), elapsedMs: 1 } }));
    const s1 = await submit([el('a')]);
    const m1 = await meta(app, s1.id);
    expect(m1.assistance).toMatchObject({ classification: 'assisted', hintsUsed: 2, totalInteractions: 2, depthDistribution: { '1': 1, '2': 1, '3': 0 }, topics: ['Idempotency'] });
    expect(m1.assistance.costUsd).toBeCloseTo(0.02);

    await request(app, iv.id, 'direction', [el('a'), el('b')]); await finish(app);
    await request(app, iv.id, 'deeper', [el('a'), el('b')]); await finish(app);
    expect(await meta(app, s1.id)).toEqual(m1); // earlier submission is unchanged
    const s2 = await submit([el('a'), el('b')]);
    expect((await meta(app, s2.id)).assistance).toMatchObject({ hintsUsed: 3, totalInteractions: 4 });
  });
  it('assistance does not alter the review score or the rubric', async () => {
    const a = await setup(); const b = await setup(); await auth(b.app, b.iv.id);
    await request(b.app, b.iv.id, 'hint'); await finish(b.app);
    const run = async (s: typeof a, iv: string) => {
      const sub = body(await s.app.inject({ method: 'POST', url: `/api/interviews/${iv}/submit`, payload: { png: pngBytes().toString('base64'), excalidraw: doc([el('a')]), elapsedMs: 1 } }));
      const r = body(await s.app.inject({ method: 'POST', url: `/api/submissions/${sub.id}/review`, payload: {} })); await s.app.reviews.idle();
      return body(await s.app.inject({ url: `/api/reviews/${r.review.id}` }));
    };
    const [ra, rb] = [await run(a, a.iv.id), await run(b, b.iv.id)];
    expect(ra.score).toBe(rb.score);
    expect(ra.verdict).toBe(rb.verdict);
    expect(ra.effort).toBe('high'); expect(rb.effort).toBe('high');
  });
});
