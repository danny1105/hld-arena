import { describe, expect, it } from 'vitest';
import { createGuard, freezeForSubmit, interactionState, reviewElapsedMs, timerAfterSubmit, type ReviewStatus } from '../src/web/lifecycle';
import { elapsedMs, type TimerState } from '../src/web/timer';

const running = (acc: number, since: number): TimerState => ({ accumulatedMs: acc, runningSince: since });

describe('timer on submit', () => {
  it('pauses immediately and captures the duration at click time', () => {
    const f = freezeForSubmit(running(60_000, 1_000), 11_000);
    expect(f.frozen.runningSince).toBeNull();
    expect(f.capturedMs).toBe(70_000);
    expect(f.wasRunning).toBe(true);
    // later wall-clock time (dialogs, export, Claude) does not change the frozen duration
    expect(elapsedMs(f.frozen, 11_000 + 3_600_000)).toBe(70_000);
  });
  it('an already paused timer is unchanged', () => {
    const paused: TimerState = { accumulatedMs: 5_000, runningSince: null };
    const f = freezeForSubmit(paused, 99);
    expect(f).toMatchObject({ frozen: paused, capturedMs: 5_000, wasRunning: false });
  });
  it('declining or failing before a snapshot restores a running timer without counting the gap', () => {
    const f = freezeForSubmit(running(0, 0), 10_000);
    for (const o of ['declined', 'failed-before-snapshot'] as const) {
      const t = timerAfterSubmit(f, o, 70_000); // 60s spent in dialogs/export
      expect(t.runningSince).toBe(70_000);
      expect(elapsedMs(t, 70_000)).toBe(10_000);
    }
  });
  it('restoring a previously paused timer leaves it paused', () => {
    const f = freezeForSubmit({ accumulatedMs: 3_000, runningSince: null }, 5);
    for (const o of ['declined', 'failed-before-snapshot'] as const) expect(timerAfterSubmit(f, o, 100).runningSince).toBeNull();
  });
  it('stays paused once a submission exists, through completion, failure and cancellation', () => {
    const f = freezeForSubmit(running(0, 0), 10_000);
    for (const o of ['review-started', 'review-finished'] as const) {
      const t = timerAfterSubmit(f, o, 999_999);
      expect(t.runningSince).toBeNull();
      expect(elapsedMs(t, 999_999)).toBe(10_000);
    }
  });
});

describe('interaction locking', () => {
  const st = (submitting: boolean, reviewStatus: ReviewStatus | null, reportOpen = false) => interactionState({ submitting, reviewStatus, reportOpen });
  it('locks controls and canvas while submitting', () => {
    expect(st(true, null)).toEqual({ busy: true, canvasViewOnly: true, controlsDisabled: true, cancelEnabled: false });
  });
  it.each(['PENDING', 'RUNNING'] as const)('locks while review is %s, but Cancel stays available', (s) => {
    expect(st(false, s, true)).toEqual({ busy: true, canvasViewOnly: true, controlsDisabled: true, cancelEnabled: true });
  });
  it.each(['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'] as const)('releases the execution lock when review is %s', (s) => {
    expect(st(false, s)).toEqual({ busy: false, canvasViewOnly: false, controlsDisabled: false, cancelEnabled: false });
  });
  it('keeps the canvas view-only while a report is open, until Improve Design closes it', () => {
    expect(st(false, 'COMPLETED', true)).toMatchObject({ busy: false, canvasViewOnly: true, controlsDisabled: false });
    expect(st(false, 'COMPLETED', false).canvasViewOnly).toBe(false);
  });
  it('is derived from persisted review status, so a refresh restores the lock', () => {
    // after refresh React state is empty (submitting=false, report closed); the persisted RUNNING review alone locks the UI
    expect(st(false, 'RUNNING').controlsDisabled).toBe(true);
    expect(st(false, 'INTERRUPTED').controlsDisabled).toBe(false);
    expect(st(false, null).controlsDisabled).toBe(false);
  });
});

describe('guards and review timing', () => {
  it('rejects a duplicate action while one is in flight', () => {
    const g = createGuard();
    expect(g.tryEnter()).toBe(true);
    expect(g.tryEnter()).toBe(false);
    expect(g.tryEnter()).toBe(false);
    g.leave();
    expect(g.tryEnter()).toBe(true);
  });
  it('review elapsed time is separate and derived from the review row', () => {
    const base = { createdAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:10.000Z', completedAt: null };
    expect(reviewElapsedMs({ ...base, status: 'RUNNING' }, Date.parse('2026-01-01T00:01:10.000Z'))).toBe(60_000);
    expect(reviewElapsedMs({ ...base, startedAt: null, status: 'PENDING' }, Date.parse('2026-01-01T00:00:05.000Z'))).toBe(5_000);
    expect(reviewElapsedMs({ ...base, completedAt: '2026-01-01T00:01:16.000Z', status: 'COMPLETED' }, Date.now())).toBe(66_000);
  });
});
