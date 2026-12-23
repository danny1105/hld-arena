// Shared session-start path for targeted ("Choose question") and random practice. Kept free of React so the
// safeguards (block, confirm, flush, create, open) are testable. Order matters and is the whole point:
//   1. refuse while an evaluation / trainer request / other action is active   (nothing touched)
//   2. confirm only when the current design holds meaningful work               (cancel = nothing touched)
//   3. lock the canvas, persist pending changes to the CURRENT session          (failure = stay put)
//   4. create the new session on the server, then open it                       (failure = stay put)

export type StartTarget =
  | { kind: 'question'; questionId: string }
  | { kind: 'random'; track: string };

/** Request body for POST /api/interviews. An explicit id never carries a track filter; "all" means no filter. */
export function sessionRequestBody(t: StartTarget): { questionId: string } | { tracks?: string[] } {
  if (t.kind === 'question') return { questionId: t.questionId };
  return t.track === 'all' ? {} : { tracks: [t.track] };
}

/** Why a transition must not start right now, or null. Active operations are never interrupted or orphaned. */
export function transitionBlocker(s: { reviewActive: boolean; trainerBusy: boolean; actionInFlight: boolean }): string | null {
  if (s.reviewActive) return 'An AI evaluation is running for this design. Wait for it to finish or cancel it before starting another question.';
  if (s.trainerBusy) return 'An AI trainer request is running for this design. Wait for it to finish or cancel it before starting another question.';
  if (s.actionInFlight) return 'Another action is still in progress. Try again in a moment.';
  return null;
}

/** Work worth a confirmation before the workspace is replaced: a drawing, recorded time, or a submitted review. */
export const hasMeaningfulWork = (w: { elementCount: number; elapsedMs: number; hasReview: boolean }): boolean =>
  w.elementCount > 0 || w.elapsedMs > 0 || w.hasReview;

export type TransitionResult =
  | { status: 'started' }
  | { status: 'cancelled' }
  | { status: 'blocked' | 'failed'; message: string };

export interface TransitionDeps<S> {
  blocker(): string | null;
  meaningful(): boolean;
  confirm(message: string): boolean;
  /** Persist pending canvas changes of the current session. Resolves false on failure. */
  flush(): Promise<boolean>;
  /** True when edits arrived after the last successful flush. */
  isDirty(): boolean;
  /** Freeze/unfreeze editing of the current canvas while the switch is in flight. */
  lock(on: boolean): void;
  create(target: StartTarget): Promise<S>;
  open(session: S): void;
}

export const CONFIRM_REPLACE = 'Start a new question? The current interview is saved and kept.';

export async function transitionSession<S>(d: TransitionDeps<S>, target: StartTarget): Promise<TransitionResult> {
  const blocked = d.blocker();
  if (blocked) return { status: 'blocked', message: blocked };
  if (d.meaningful() && !d.confirm(CONFIRM_REPLACE)) return { status: 'cancelled' };
  d.lock(true);
  try {
    // Flush, then once more if an edit or timer tick slipped in, so nothing pending can be dropped or reach the new session.
    for (let pass = 0; pass < 2; pass++) {
      if (pass > 0 && !d.isDirty()) break;
      if (!(await d.flush())) return { status: 'failed', message: 'Could not save the current interview; staying here.' };
    }
    if (d.isDirty()) return { status: 'failed', message: 'The current interview changed while saving; staying here. Try again.' };
    let next: S;
    try { next = await d.create(target); } catch (e) { return { status: 'failed', message: e instanceof Error ? e.message : String(e) }; }
    d.open(next);
    return { status: 'started' };
  } finally { d.lock(false); }
}
