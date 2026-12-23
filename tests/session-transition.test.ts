import { describe, expect, it } from 'vitest';
import {
  CONFIRM_REPLACE, hasMeaningfulWork, sessionRequestBody, transitionBlocker, transitionSession, type StartTarget, type TransitionDeps,
} from '../src/web/session';

const target: StartTarget = { kind: 'question', questionId: 'url-shortener' };

/** Fake deps that record the order of every side effect. */
function harness(over: Partial<TransitionDeps<string>> & { dirtyAfterFlush?: boolean[]; flushResults?: boolean[] } = {}) {
  const log: string[] = [];
  const flushes = [...(over.flushResults ?? [])];
  const dirty = [...(over.dirtyAfterFlush ?? [])];
  const deps: TransitionDeps<string> = {
    blocker: () => null,
    meaningful: () => true,
    confirm: (m) => { log.push(`confirm:${m}`); return true; },
    flush: async () => { log.push('flush'); return flushes.length ? flushes.shift()! : true; },
    isDirty: () => (dirty.length ? dirty.shift()! : false),
    lock: (on) => { log.push(on ? 'lock' : 'unlock'); },
    create: async (t) => { log.push(`create:${t.kind === 'question' ? t.questionId : 'random'}`); return 'NEW'; },
    open: (s) => { log.push(`open:${s}`); },
    ...over,
  };
  return { deps, log };
}

describe('sessionRequestBody', () => {
  it('sends only the stable id for a targeted start, whatever track is selected', () => {
    expect(sessionRequestBody({ kind: 'question', questionId: 'url-shortener' })).toEqual({ questionId: 'url-shortener' });
  });
  it('sends the track filter for random starts, and nothing for All Tracks', () => {
    expect(sessionRequestBody({ kind: 'random', track: 'hft' })).toEqual({ tracks: ['hft'] });
    expect(sessionRequestBody({ kind: 'random', track: 'all' })).toEqual({});
  });
});

describe('transitionBlocker / hasMeaningfulWork', () => {
  it('blocks, with an explanation, for an evaluation, a trainer request or another action', () => {
    expect(transitionBlocker({ reviewActive: false, trainerBusy: false, actionInFlight: false })).toBeNull();
    expect(transitionBlocker({ reviewActive: true, trainerBusy: false, actionInFlight: false })).toMatch(/AI evaluation is running/);
    expect(transitionBlocker({ reviewActive: false, trainerBusy: true, actionInFlight: false })).toMatch(/trainer request is running/);
    expect(transitionBlocker({ reviewActive: false, trainerBusy: false, actionInFlight: true })).toMatch(/Another action/);
  });
  it('an empty untouched canvas is not meaningful; a drawing, recorded time or a review is', () => {
    expect(hasMeaningfulWork({ elementCount: 0, elapsedMs: 0, hasReview: false })).toBe(false);
    expect(hasMeaningfulWork({ elementCount: 1, elapsedMs: 0, hasReview: false })).toBe(true);
    expect(hasMeaningfulWork({ elementCount: 0, elapsedMs: 1, hasReview: false })).toBe(true);
    expect(hasMeaningfulWork({ elementCount: 0, elapsedMs: 0, hasReview: true })).toBe(true);
  });
});

describe('transitionSession', () => {
  it('confirms, persists the current session, creates the new one, then opens it, in that order', async () => {
    const { deps, log } = harness();
    expect(await transitionSession(deps, target)).toEqual({ status: 'started' });
    expect(log).toEqual([`confirm:${CONFIRM_REPLACE}`, 'lock', 'flush', 'create:url-shortener', 'open:NEW', 'unlock']);
  });

  it('does not ask for confirmation when the workspace is empty', async () => {
    const { deps, log } = harness({ meaningful: () => false });
    expect((await transitionSession(deps, target)).status).toBe('started');
    expect(log.some((l) => l.startsWith('confirm'))).toBe(false);
  });

  it('cancelling the confirmation changes nothing: no lock, flush, create or open', async () => {
    const { deps, log } = harness({ confirm: (m) => { log2.push(m); return false; } });
    const log2: string[] = [];
    expect(await transitionSession(deps, target)).toEqual({ status: 'cancelled' });
    expect(log).toEqual([]);
    expect(log2).toHaveLength(1);
  });

  it.each([
    ['evaluation', 'An AI evaluation is running'],
    ['trainer request', 'trainer request is running'],
  ])('is blocked while a %s is active, before any prompt or side effect', async (_n, text) => {
    const { deps, log } = harness({ blocker: () => text });
    const r = await transitionSession(deps, target);
    expect(r).toEqual({ status: 'blocked', message: text });
    expect(log).toEqual([]);
  });

  it('waits for the pending autosave to finish before the new session is even requested', async () => {
    let release!: () => void;
    const log: string[] = [];
    const { deps } = harness({
      flush: () => new Promise<boolean>((res) => { log.push('flush:start'); release = () => { log.push('flush:done'); res(true); }; }),
      create: async () => { log.push('create'); return 'NEW'; },
      open: () => { log.push('open'); },
    });
    const p = transitionSession(deps, target);
    await Promise.resolve();
    expect(log).toEqual(['flush:start']); // nothing happens while the save is outstanding
    release();
    await p;
    expect(log).toEqual(['flush:start', 'flush:done', 'create', 'open']);
  });

  it('flushes again when an edit slipped in during the first save', async () => {
    const { deps, log } = harness({ dirtyAfterFlush: [true, false, false] });
    expect((await transitionSession(deps, target)).status).toBe('started');
    expect(log.filter((l) => l === 'flush')).toHaveLength(2);
    expect(log.indexOf('create:url-shortener')).toBeGreaterThan(log.lastIndexOf('flush'));
  });

  it('stays on the current session, creating nothing, if saving fails', async () => {
    const { deps, log } = harness({ flushResults: [false] });
    const r = await transitionSession(deps, target);
    expect(r).toMatchObject({ status: 'failed' });
    expect(log).toEqual([`confirm:${CONFIRM_REPLACE}`, 'lock', 'flush', 'unlock']);
  });

  it('stays put if the canvas keeps changing and cannot be persisted', async () => {
    const { deps, log } = harness({ dirtyAfterFlush: [true, true, true] });
    expect((await transitionSession(deps, target)).status).toBe('failed');
    expect(log.some((l) => l.startsWith('create') || l.startsWith('open'))).toBe(false);
    expect(log.at(-1)).toBe('unlock');
  });

  it('reports the server error (unknown or retired question), never opens anything, and unlocks', async () => {
    const { deps, log } = harness({ create: async () => { throw new Error('Unknown or retired question: x'); } });
    expect(await transitionSession(deps, target)).toEqual({ status: 'failed', message: 'Unknown or retired question: x' });
    expect(log).not.toContain('open:NEW');
    expect(log.at(-1)).toBe('unlock');
  });

  it('uses the same path for random starts', async () => {
    const { deps, log } = harness();
    await transitionSession(deps, { kind: 'random', track: 'all' });
    expect(log).toContain('create:random');
  });
});
