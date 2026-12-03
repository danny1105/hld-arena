import { afterEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app';
import { cleanupDirs, tmp } from './fixtures';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  cleanupDirs();
});
const start = async (dataDir: string) => { const a = await buildApp({ dataDir, rng: () => 0 }); apps.push(a); return a; };

const el = (id: string, extra: object = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1, ...extra });
const scene = (elements: object[], elapsedMs = 0) => ({ elements, appState: { viewBackgroundColor: '#fff' }, files: {}, elapsedMs });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
const doc = (elements: object[]) => JSON.stringify({ type: 'excalidraw', version: 2, elements, files: {} });

async function newInterview(app: FastifyInstance) {
  return (await app.inject({ method: 'POST', url: '/api/interviews' })).json() as { id: string; title: string };
}
const save = (app: FastifyInstance, id: string, body: unknown) => app.inject({ method: 'PUT', url: `/api/interviews/${id}`, payload: body as object });

describe('persistence & recovery', () => {
  it('restores the active interview, drawing and elapsed time after restart', async () => {
    const dir = tmp();
    let app = await start(dir);
    const iv = await newInterview(app);
    expect((await save(app, iv.id, scene([el('a')], 12345))).statusCode).toBe(200);
    await apps.pop()!.close();

    app = await start(dir);
    const { interview } = (await app.inject({ url: '/api/interviews/active' })).json() as { interview: any };
    expect(interview.id).toBe(iv.id);
    expect(interview.title).toBe(iv.title);
    expect(interview.elapsedMs).toBe(12345);
    expect(interview.elements.map((e: any) => e.id)).toEqual(['a']);
    expect(interview.appState).toEqual({ viewBackgroundColor: '#fff' });
  });

  it('keeps previous interviews when starting a new one', async () => {
    const app = await start(tmp());
    const first = await newInterview(app);
    await save(app, first.id, scene([el('a')]));
    const second = await newInterview(app);
    expect(second.id).not.toBe(first.id);
    const list = (await app.inject({ url: '/api/interviews' })).json() as { id: string; status: string }[];
    expect(list.map((i) => [i.id, i.status]).sort()).toEqual([[first.id, 'archived'], [second.id, 'active']].sort());
    expect((await save(app, first.id, scene([el('a'), el('b')]))).statusCode).toBe(200); // still addressable
  });

  it('rejects bad saves without touching the stored drawing', async () => {
    const app = await start(tmp());
    const iv = await newInterview(app);
    await save(app, iv.id, scene([el('a')]));
    for (const bad of [{}, scene([{ nope: 1 }]), { ...scene([]), elapsedMs: -1 }, { ...scene([el('x')]), files: [] }]) {
      expect((await save(app, iv.id, bad)).statusCode).toBe(400);
    }
    expect((await save(app, 'missing', scene([]))).statusCode).toBe(404);
    const { interview } = (await app.inject({ url: '/api/interviews/active' })).json() as { interview: any };
    expect(interview.elements.map((e: any) => e.id)).toEqual(['a']);
  });
});

describe('submission', () => {
  const submit = (app: FastifyInstance, id: string, png: string, excalidraw: string) =>
    app.inject({ method: 'POST', url: `/api/interviews/${id}/submit`, payload: { png, excalidraw } });

  it('creates four files and blocks duplicate content, even with new version numbers', async () => {
    const dir = tmp();
    const app = await start(dir);
    const iv = await newInterview(app);
    await save(app, iv.id, scene([el('a')], 5000));

    const r1 = (await submit(app, iv.id, PNG, doc([el('a')]))).json() as any;
    expect(r1.duplicate).toBe(false);
    expect(readdirSync(join(dir, 'submissions', r1.id)).sort()).toEqual(['context.json', 'design.excalidraw', 'design.png', 'metadata.json']);
    const meta = JSON.parse(readFileSync(join(dir, 'submissions', r1.id, 'metadata.json'), 'utf8'));
    expect(meta).toMatchObject({ interviewId: iv.id, contentHash: r1.contentHash, elapsedMs: 5000 });

    const r2 = (await submit(app, iv.id, PNG, doc([el('a', { version: 7, versionNonce: 3 })]))).json() as any;
    expect(r2).toMatchObject({ duplicate: true, id: r1.id, contentHash: r1.contentHash });

    const r3 = (await submit(app, iv.id, PNG, doc([el('a'), el('b')]))).json() as any;
    expect(r3.duplicate).toBe(false);
    expect(r3.contentHash).not.toBe(r1.contentHash);
  });

  it('serves stored files and refuses empty or malformed input', async () => {
    const app = await start(tmp());
    const iv = await newInterview(app);
    expect((await submit(app, iv.id, PNG, doc([el('a', { isDeleted: true })]))).statusCode).toBe(400);
    expect((await submit(app, iv.id, PNG, 'not json')).statusCode).toBe(400);
    expect((await submit(app, iv.id, Buffer.from('hello world').toString('base64'), doc([el('a')]))).statusCode).toBe(400);
    expect((await submit(app, 'missing', PNG, doc([el('a')]))).statusCode).toBe(404);
    const r = (await submit(app, iv.id, PNG, doc([el('a')]))).json() as any;
    const ctx = await app.inject({ url: `/api/submissions/${r.id}/context.json` });
    expect(ctx.json()).toMatchObject({ schemaVersion: 1, question: { title: iv.title } });
    expect((await app.inject({ url: `/api/submissions/${r.id}/design.png` })).rawPayload.length).toBe(11);
  });
});
