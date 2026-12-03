// Pure submission/review lifecycle rules for the UI, kept separate from React so they can be tested.
import { elapsedMs, pauseTimer, startTimer, type TimerState } from './timer';

export type ReviewStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';
export const isActive = (s: ReviewStatus | null | undefined) => s === 'PENDING' || s === 'RUNNING';

export interface Interaction {
  /** Execution lock: a submission or review is in flight. */
  busy: boolean;
  /** Excalidraw view mode: no drawing edits, pan/zoom still work. */
  canvasViewOnly: boolean;
  /** Timer, Save, Export, New Question, Submit... */
  controlsDisabled: boolean;
  cancelEnabled: boolean;
}

/**
 * Derived from the persisted review status (not just React state) so a refresh restores the same lock.
 * The canvas also stays view-only while a report is open, until the user chooses Improve Design.
 */
export function interactionState(i: { submitting: boolean; reviewStatus: ReviewStatus | null; reportOpen: boolean }): Interaction {
  const reviewing = isActive(i.reviewStatus);
  const busy = i.submitting || reviewing;
  return { busy, canvasViewOnly: busy || i.reportOpen, controlsDisabled: busy, cancelEnabled: reviewing };
}

/** Single-flight guard: a second action while one is in flight is rejected synchronously. */
export function createGuard() {
  let held = false;
  return {
    tryEnter(): boolean { if (held) return false; held = true; return true; },
    leave() { held = false; },
    get held() { return held; },
  };
}

export interface Freeze { frozen: TimerState; capturedMs: number; wasRunning: boolean }

/** Pause immediately at click time and capture the final interview duration. */
export function freezeForSubmit(timer: TimerState, now: number): Freeze {
  const frozen = pauseTimer(timer, now);
  return { frozen, capturedMs: elapsedMs(frozen, now), wasRunning: timer.runningSince !== null };
}

export type SubmitOutcome =
  | 'declined'              // user declined the paid-review confirmation
  | 'failed-before-snapshot' // save/export/submission failed; no valid submission exists
  | 'review-started'        // a submission exists and a review was started or an existing report shown
  | 'review-finished';      // completed, failed, cancelled or interrupted

/**
 * Timer after a submit attempt. Declined/failed-before-snapshot restore the previous state (running
 * resumes from the frozen duration, so dialog/export time is not counted). Once a submission exists the
 * timer stays paused, and never resumes by itself.
 */
export function timerAfterSubmit(f: Freeze, outcome: SubmitOutcome, now: number): TimerState {
  if ((outcome === 'declined' || outcome === 'failed-before-snapshot') && f.wasRunning) return startTimer(f.frozen, now);
  return f.frozen;
}

/** Review processing time, kept separate from the interview timer. */
export function reviewElapsedMs(r: { startedAt: string | null; createdAt?: string; completedAt: string | null; status: ReviewStatus }, now: number): number | null {
  const start = Date.parse(r.startedAt ?? r.createdAt ?? '');
  if (!Number.isFinite(start)) return null;
  const end = isActive(r.status) ? now : Date.parse(r.completedAt ?? '');
  return Number.isFinite(end) ? Math.max(0, end - start) : null;
}
