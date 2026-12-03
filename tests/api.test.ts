import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app';
import { questions } from '../content/questions';

describe('api', () => {
  it('health', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, app: 'hld-arena' });
  });
  it('next returns only title, no repeats until exhausted', async () => {
    const app = await buildApp({ rng: () => 0 });
    const seen = new Set<string>();
    for (let i = 0; i < questions.length; i++) {
      const res = await app.inject({ method: 'POST', url: '/api/questions/next' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(['title']);
      seen.add(body.title as string);
    }
    expect(seen.size).toBe(questions.length);
  });
});

describe('question tracks', () => {
  const titleTracks = (title: string) => questions.find((x) => x.title === title)!.tracks;
  it('lists tracks with question counts', async () => {
    const app = await buildApp();
    const res = (await app.inject({ url: '/api/tracks' })).json() as { id: string; label: string; count: number }[];
    expect(res.map((t) => t.id)).toEqual(['big-tech', 'hft', 'ai-labs', 'india']);
    for (const t of res) expect(t.count).toBe(questions.filter((x) => x.tracks.includes(t.id as never)).length);
  });
  it('draws a new interview question only from the selected track(s)', async () => {
    const app = await buildApp({ rng: () => 0.3 });
    for (let i = 0; i < 6; i++) {
      const iv = (await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: ['hft'] } })).json() as { title: string };
      expect(titleTracks(iv.title)).toContain('hft');
    }
    const multi = (await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: ['hft', 'india'] } })).json() as { title: string };
    expect(titleTracks(multi.title).some((t) => t === 'hft' || t === 'india')).toBe(true);
  });
  it('no body or empty tracks means all questions; unknown tracks are rejected', async () => {
    const app = await buildApp({ rng: () => 0 });
    expect((await app.inject({ method: 'POST', url: '/api/interviews' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: [] } })).statusCode).toBe(200);
    const bad = await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: ['faang'] } });
    expect(bad.statusCode).toBe(400);
  });
  it('keeps a separate no-repeat rotation per track filter and errors when a track has no questions', async () => {
    const pool = questions.filter((x) => x.tracks.includes('hft'));
    const app = await buildApp({ rng: () => 0, pool });
    const seen = new Set<string>();
    for (let i = 0; i < pool.length; i++) seen.add(((await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: ['hft'] } })).json() as { title: string }).title);
    expect(seen.size).toBe(pool.length);
    expect((await app.inject({ method: 'POST', url: '/api/interviews', payload: { tracks: ['ai-labs'] } })).statusCode).toBe(400);
  });
});
