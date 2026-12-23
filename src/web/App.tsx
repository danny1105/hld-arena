import { useCallback, useEffect, useRef, useState } from 'react';
import { Excalidraw, exportToBlob, serializeAsJSON } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { ReportView } from './report/ReportView';
import { ProgressView } from './progress/ProgressView';
import type { ReviewView } from './report/types';
import { useTheme } from './theme';
import { TRACK_IDS } from '../../content/questions';
import { CapIcon, TrainerSidebar } from './trainer/TrainerSidebar';
import { QuestionPicker } from './practice/QuestionPicker';
import type { BankQuestion } from './practice/model';
import { candidateElements, type RawElement } from '../shared/extract';
import { hasMeaningfulWork, sessionRequestBody, transitionBlocker, transitionSession, type StartTarget, type TransitionResult } from './session';
import { activeInteraction, type Action, type TrainerState } from './trainer/model';
import {
  createGuard, freezeForSubmit, interactionState, isActive, timerAfterSubmit, type SubmitOutcome,
} from './lifecycle';
import {
  elapsedMs, formatElapsed, initialTimer, pauseTimer, startTimer, type TimerState,
} from './timer';

type El = { id: string; type: string; version?: number; isDeleted?: boolean; fileId?: string | null };
type Files = Record<string, unknown>;
interface SceneApi {
  getSceneElements(): readonly El[];
  getAppState(): Record<string, unknown>;
  getFiles(): Files;
}
interface Interview {
  id: string; title: string; elapsedMs: number;
  elements: El[]; appState: Record<string, unknown>; files: Files;
}
type SaveState = 'saved' | 'unsaved' | 'saving' | 'error';

const AUTOSAVE_MS = 1500;
const TICK_SAVE_MS = 15000;
// Only these UI settings are worth restoring.
const APP_STATE_KEYS = ['viewBackgroundColor', 'scrollX', 'scrollY', 'zoom', 'gridSize'];

const pick = (s: Record<string, unknown>) => Object.fromEntries(APP_STATE_KEYS.filter((k) => k in s).map((k) => [k, s[k]]));
const usedFiles = (els: readonly El[], files: Files): Files =>
  Object.fromEntries(els.filter((e) => e.fileId && files[e.fileId]).map((e) => [e.fileId!, files[e.fileId!]]));
const TRACK_KEY = 'hld-arena-track';
function readTrack(): string {
  try { const v = localStorage.getItem(TRACK_KEY); return v && TRACK_IDS.includes(v) ? v : 'all'; } catch { return 'all'; }
}
function saveTrack(v: string) {
  try { localStorage.setItem(TRACK_KEY, v); } catch { /* storage unavailable */ }
}
const elementsSig = (els: readonly El[]) => els.filter((e) => !e.isDeleted).map((e) => `${e.id}:${e.version}`).join(',');
const signature = (els: readonly El[], s: Record<string, unknown>) =>
  els.map((e) => `${e.id}:${e.version}`).join(',') + JSON.stringify(pick(s));

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve((r.result as string).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export function App() {
  const [iv, setIv] = useState<Interview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [timer, setTimer] = useState<TimerState>(initialTimer);
  const [now, setNow] = useState(() => Date.now());
  const [save, setSave] = useState<{ state: SaveState; at?: Date; msg?: string }>({ state: 'saved' });
  const [working, setWorking] = useState(false); // any local action in flight (export, save-submit, new)
  const [submitting, setSubmitting] = useState(false); // submit flow specifically (locks the canvas)
  const [review, setReview] = useState<ReviewView | null>(null);
  const [showReview, setShowReview] = useState(false); // full-page report visible
  const [viewHold, setViewHold] = useState(false); // canvas stays read-only after a report until Improve Design
  const [showProgress, setShowProgress] = useState(false); // Progress tab (read-only overlay)
  const theme = useTheme();
  // Question track filter ("all" or one track id); remembered locally and used when a new question is drawn.
  const [track, setTrack] = useState<string>(readTrack);
  const [tracks, setTracks] = useState<{ id: string; label: string; count: number }[]>([]);
  const trackRef = useRef(track);
  trackRef.current = track;
  // Single session-creation request for both targeted (explicit question id) and random (track-filtered) starts.
  const createSession = async (target: StartTarget) => json<Interview>(await fetch('/api/interviews', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sessionRequestBody(target)),
  }));
  const [bank, setBank] = useState<BankQuestion[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMsg, setPickerMsg] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false); // canvas is read-only while a question switch persists the current one
  // AI trainer sidebar (hidden by default; opening it never calls Claude)
  const [showTrainer, setShowTrainer] = useState(false);
  const [trainer, setTrainer] = useState<TrainerState | null>(null);
  const [trRequesting, setTrRequesting] = useState(false);
  const [trError, setTrError] = useState<string | null>(null);
  const [trNotice, setTrNotice] = useState<string | null>(null);
  const [trSelected, setTrSelected] = useState<string | null>(null);
  const [draftSig, setDraftSig] = useState('');
  const requestSigs = useRef<Record<string, string>>({});
  const showTrainerRef = useRef(false);
  const trGuard = useRef(createGuard()).current;

  const apiRef = useRef<SceneApi | null>(null);
  const apiIv = useRef<string | null>(null); // which interview the mounted editor belongs to
  const ivId = useRef<string | null>(null);
  const timerRef = useRef(timer);
  timerRef.current = timer;
  // Update the ref synchronously so a save issued right after sees the frozen timer.
  const setTimerNow = (t: TimerState) => { timerRef.current = t; setTimer(t); };
  const guard = useRef(createGuard()).current;
  const cancelling = useRef(false);
  const dirty = useRef(false);
  const lastSig = useRef('');
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  const running = timer.runningSince !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [running]);

  // One save at a time. On failure the scene stays in the editor and stays marked dirty.
  const doSave = useCallback((keepalive = false): Promise<boolean> => {
    chain.current = chain.current.then(async () => {
      const api = apiRef.current, id = ivId.current;
      // Never write an editor's scene under another interview's id (editor and id switch at slightly different moments).
      if (!api || !id || apiIv.current !== id || !dirty.current) return true;
      dirty.current = false;
      setSave((s) => ({ ...s, state: 'saving' }));
      try {
        const elements = api.getSceneElements().filter((e) => !e.isDeleted);
        const res = await fetch(`/api/interviews/${id}`, {
          method: 'PUT', keepalive, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            elements, appState: pick(api.getAppState()), files: usedFiles(elements, api.getFiles()),
            elapsedMs: elapsedMs(timerRef.current, Date.now()),
          }),
        });
        await json(res);
        setSave({ state: dirty.current ? 'unsaved' : 'saved', at: new Date() });
        if (showTrainerRef.current) void loadTrainer(); // read-only: refreshes stale flags
        return true;
      } catch (e) {
        dirty.current = true;
        setSave((s) => ({ state: 'error', at: s.at, msg: e instanceof Error ? e.message : String(e) }));
        return false;
      }
    });
    return chain.current;
  }, []);

  const markDirty = useCallback(() => {
    dirty.current = true;
    setSave((s) => (s.state === 'saving' ? s : { ...s, state: 'unsaved' }));
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void doSave(), AUTOSAVE_MS);
  }, [doSave]);

  const flush = useCallback(async () => {
    if (debounce.current) clearTimeout(debounce.current);
    return doSave();
  }, [doSave]);

  // Persist elapsed time while the timer runs, and on every start/pause.
  useEffect(() => {
    if (!running) return;
    const id = setInterval(markDirty, TICK_SAVE_MS);
    return () => clearInterval(id);
  }, [running, markDirty]);

  useEffect(() => {
    const onHide = () => { if (dirty.current) void doSave(true); };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [doSave]);

  const reviewActive = isActive(review?.status);
  const reviewId = review?.id;
  useEffect(() => {
    if (!reviewActive || !reviewId) return;
    const t = setInterval(() => {
      void fetch(`/api/reviews/${reviewId}`).then((r) => json<ReviewView>(r)).then(setReview).catch(() => undefined);
    }, 2000);
    return () => clearInterval(t);
  }, [reviewActive, reviewId]);

  const open = useCallback((i: Interview) => {
    if (debounce.current) clearTimeout(debounce.current); // a pending autosave belongs to the previous session
    ivId.current = i.id;
    lastSig.current = signature(i.elements, i.appState);
    dirty.current = false;
    setIv(i);
    setTimer({ accumulatedMs: i.elapsedMs, runningSince: null }); // always restored paused
    setSave({ state: 'saved' });
    setError(null);
    setReview(null);
    setShowReview(false);
    setViewHold(false);
    setTrainer(null); setTrSelected(null); setTrError(null); setTrNotice(null); requestSigs.current = {};
    setDraftSig(elementsSig(i.elements));
    void loadTrainer(i.id); // read-only: restores hint history
    // Read-only lookup of an existing review; never starts one.
    void fetch(`/api/interviews/${i.id}/review`).then((r) => json<{ review: ReviewView | null }>(r))
      .then((d) => {
        if (ivId.current !== i.id) return;
        setReview(d.review);
        // Restore the lock and view of an in-flight review; polling continues, nothing is restarted.
        if (d.review && isActive(d.review.status)) { setShowReview(true); setViewHold(true); }
      }).catch(() => undefined);
  }, []);

  useEffect(() => {
    void fetch('/api/questions').then((r) => json<BankQuestion[]>(r)).then(setBank).catch(() => undefined);
  }, []);
  useEffect(() => {
    void fetch('/api/tracks').then((r) => json<{ id: string; label: string; count: number }[]>(r)).then(setTracks).catch(() => undefined);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const { interview } = await json<{ interview: Interview | null }>(await fetch('/api/interviews/active'));
        open(interview ?? (await createSession({ kind: 'random', track: trackRef.current })));
      } catch (e) {
        setError(`Could not load interview: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  }, [open]);

  const reviewStatus = review?.status ?? null;
  const reviewStatusRef = useRef(reviewStatus);
  reviewStatusRef.current = reviewStatus;
  const ix = interactionState({ submitting, reviewStatus, reportOpen: showReview || viewHold });
  const locked = working || ix.controlsDisabled;

  /** Application-level guard: one action at a time, and none while a review is active. */
  const exclusive = async (fn: () => Promise<void>, isSubmit = false) => {
    if (isActive(reviewStatusRef.current) || !guard.tryEnter()) return;
    setWorking(true); setNotice(null);
    if (isSubmit) setSubmitting(true);
    try { await fn(); } catch (e) { setNotice(e instanceof Error ? e.message : String(e)); } finally {
      guard.leave(); setWorking(false); setSubmitting(false);
    }
  };

  const trainerRef = useRef(trainer);
  trainerRef.current = trainer;

  /**
   * The one way to start a question, targeted or random. Blocks while an evaluation or trainer request is active,
   * confirms only when there is meaningful work, persists the current session first, and only then opens the new one.
   */
  const startSession = async (target: StartTarget): Promise<TransitionResult> => {
    if (!guard.tryEnter()) return { status: 'blocked', message: transitionBlocker({ reviewActive: false, trainerBusy: false, actionInFlight: true })! };
    setWorking(true); setNotice(null);
    try {
      return await transitionSession<Interview>({
        blocker: () => transitionBlocker({
          reviewActive: isActive(reviewStatusRef.current),
          trainerBusy: trGuard.held || !!activeInteraction(trainerRef.current),
          actionInFlight: false,
        }),
        meaningful: () => hasMeaningfulWork({
          // The Arena problem statement on a fresh canvas is not the candidate's work.
          elementCount: candidateElements((apiRef.current?.getSceneElements() ?? []) as unknown as RawElement[]).length,
          elapsedMs: elapsedMs(timerRef.current, Date.now()),
          hasReview: !!reviewRef.current,
        }),
        confirm: (m) => window.confirm(m),
        flush, isDirty: () => dirty.current, lock: setSwitching,
        create: createSession,
        open: (i) => { open(i); setShowProgress(false); setPickerOpen(false); setPickerMsg(null); },
      }, target);
    } finally { guard.leave(); setWorking(false); }
  };
  const reviewRef = useRef(review);
  reviewRef.current = review;
  /** `where` decides where a refusal is explained: inside the selector dialog, or in the page notice. */
  const begin = async (target: StartTarget, where: 'picker' | 'page') => {
    setPickerMsg(null);
    const r = await startSession(target);
    if (r.status === 'blocked' || r.status === 'failed') { if (where === 'picker') setPickerMsg(r.message); else setNotice(r.message); }
  };
  const openPicker = () => { if (iv && !locked) { setPickerMsg(null); setPickerOpen(true); } };

  const scene = () => {
    const api = apiRef.current;
    const elements = (api?.getSceneElements() ?? []).filter((e) => !e.isDeleted);
    if (!api || elements.length === 0) throw new Error('Nothing to export: the canvas is empty');
    return { elements, appState: api.getAppState(), files: usedFiles(elements, api.getFiles()) };
  };
  const pngOf = (s: ReturnType<typeof scene>) => exportToBlob({
    elements: s.elements as never, files: s.files as never, mimeType: 'image/png',
    appState: { ...s.appState, exportBackground: true } as never,
  });
  const jsonOf = (s: ReturnType<typeof scene>) => serializeAsJSON(s.elements as never, s.appState as never, s.files as never, 'local');
  const slug = iv?.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ?? 'design';

  const onExportPng = () => exclusive(async () => download(await pngOf(scene()), `${slug}.png`));
  const onExportJson = () => exclusive(async () => download(new Blob([jsonOf(scene())], { type: 'application/json' }), `${slug}.excalidraw`));
  const startReview = async (submissionId: string, retry: boolean) => {
    const res = await fetch(`/api/submissions/${submissionId}/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retry }),
    });
    const d = await json<{ review: ReviewView; started: boolean }>(res);
    setReview(d.review);
    setShowReview(true); setViewHold(true);
  };
  const confirmUsage = (retry: boolean) => window.confirm(
    `${retry ? 'Retry the AI review? ' : ''}AI evaluation runs Claude Sonnet (high reasoning) on your diagram and may consume Claude usage (requested budget about $0.30, not a hard cap). Continue?`);

  const onSubmit = () => exclusive(async () => {
    // Freeze the interview duration at click time; dialogs, export and review time never count.
    const f = freezeForSubmit(timerRef.current, Date.now());
    setTimerNow(f.frozen);
    // Never overlap a trainer request with the final review: stop it (the server also confirms the process ended).
    const running = activeInteraction(trainer);
    if (running) { try { await fetch(`/api/trainer/${running.id}/cancel`, { method: 'POST' }); } catch { /* server quiesces before review */ } }
    let outcome: SubmitOutcome = 'failed-before-snapshot';
    try {
      const s = scene();
      if (candidateElements(s.elements as unknown as RawElement[]).length === 0) throw new Error('Nothing to submit: add your own design to the canvas first.');
      dirty.current = true; // persist the frozen duration with the drawing
      if (!(await flush())) throw new Error('Save failed; not submitting. Your drawing is still on the canvas.');
      const png = await toBase64(await pngOf(s));
      const r = await json<{ id: string; duplicate: boolean }>(await fetch(`/api/interviews/${ivId.current}/submit`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ png, excalidraw: jsonOf(s), elapsedMs: f.capturedMs }),
      }));
      outcome = 'review-started'; // a valid immutable submission exists: the timer stays paused from here on
      setNotice(r.duplicate ? `Submission ${r.id.slice(0, 8)} already exists for this drawing.` : `Submitted ${r.id.slice(0, 8)}.`);
      // Reuse an existing review for this submission if there is one (no Claude call, no prompt).
      const latest = (await json<{ review: ReviewView | null }>(await fetch(`/api/interviews/${ivId.current}/review`))).review;
      if (latest && latest.submissionId === r.id) { setReview(latest); setShowReview(true); setViewHold(true); return; }
      if (!confirmUsage(false)) { outcome = 'declined'; setNotice(`Submitted ${r.id.slice(0, 8)}. AI review not started.`); return; }
      await startReview(r.id, false);
    } finally {
      setTimerNow(timerAfterSubmit(f, outcome, Date.now()));
    }
  }, true);

  const onRetry = () => exclusive(async () => {
    if (!review || !confirmUsage(true)) return;
    await startReview(review.submissionId, true);
  });
  const onCancel = async () => {
    if (!review || cancelling.current) return;
    cancelling.current = true;
    try {
      await json(await fetch(`/api/reviews/${review.id}/cancel`, { method: 'POST' }));
      setReview(await json<ReviewView>(await fetch(`/api/reviews/${review.id}`)));
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)); } finally { cancelling.current = false; }
  };

  const toggleTimer = () => {
    if (locked) return;
    setTimerNow(timerRef.current.runningSince !== null ? pauseTimer(timerRef.current, Date.now()) : startTimer(timerRef.current, Date.now()));
    setTimeout(markDirty, 0);
  };

  const shown = formatElapsed(elapsedMs(timer, running ? now : (timer.runningSince ?? 0)));
  const saveText = {
    saved: save.at ? `Saved ${save.at.toLocaleTimeString()}` : 'Saved', unsaved: 'Unsaved changes', saving: 'Saving…',
    error: `Save failed${save.msg ? `: ${save.msg}` : ''}`,
  }[save.state];

  // ---- AI trainer (every Claude call below is an explicit button press) ----
  const loadTrainer = useCallback(async (id = ivId.current) => {
    if (!id) return;
    try {
      const st = await json<TrainerState>(await fetch(`/api/interviews/${id}/trainer`));
      if (ivId.current === id) setTrainer(st);
    } catch { /* read-only refresh; the sidebar keeps its last state */ }
  }, []);

  useEffect(() => {
    showTrainerRef.current = showTrainer;
    if (showTrainer) void loadTrainer();
    // Excalidraw re-measures on window resize; nudge it after the pane size changes (it is never remounted).
    const raf = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => cancelAnimationFrame(raf);
  }, [showTrainer, loadTrainer]);

  const trActiveId = activeInteraction(trainer)?.id;
  useEffect(() => {
    if (!trActiveId) return;
    const t = setInterval(() => void loadTrainer(), 1500);
    return () => clearInterval(t);
  }, [trActiveId, loadTrainer]);

  const requestTrainer = async (action: Action) => {
    // Not while a submit or question switch is running, and never against an interview that is no longer open.
    if (ix.busy || guard.held || !ivId.current || !trGuard.tryEnter()) return;
    const forId = ivId.current;
    setTrRequesting(true); setTrError(null); setTrNotice(null);
    try {
      const api = apiRef.current;
      if (!api) throw new Error('The editor is not ready yet.');
      // Temporary snapshot of the current scene; no submission is created and the canvas is untouched.
      const elements = api.getSceneElements().filter((e) => !e.isDeleted);
      const files = usedFiles(elements, api.getFiles());
      const png = elements.length ? await toBase64(await pngOf({ elements, appState: api.getAppState(), files })) : null;
      const sig = elementsSig(elements);
      const res = await json<{ interaction: { id: string }; reused: boolean }>(await fetch(`/api/interviews/${ivId.current}/trainer/request`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, elements, files, elapsedMs: elapsedMs(timerRef.current, Date.now()), png }),
      }));
      if (ivId.current !== forId) return; // the user moved to another session meanwhile: do not touch its UI
      requestSigs.current[res.interaction.id] = sig;
      setTrSelected(res.interaction.id);
      if (res.reused) setTrNotice('Your drawing has not changed since this response, so it was reused instead of asking Claude again.');
      await loadTrainer();
    } catch (e) {
      if (ivId.current === forId) setTrError(e instanceof Error ? e.message : String(e));
    } finally { trGuard.leave(); setTrRequesting(false); }
  };
  const cancelTrainer = async () => {
    const id = activeInteraction(trainer)?.id;
    if (!id) return;
    try { await json(await fetch(`/api/trainer/${id}/cancel`, { method: 'POST' })); } catch (e) { setTrError(e instanceof Error ? e.message : String(e)); }
    await loadTrainer();
  };
  const setTrainerAuth = async (on: boolean) => {
    try {
      setTrainer(await json<TrainerState>(await fetch(`/api/interviews/${ivId.current}/trainer/authorize`, { method: on ? 'POST' : 'DELETE' })));
      setTrError(null);
    } catch (e) { setTrError(e instanceof Error ? e.message : String(e)); }
  };

  const improve = () => { setShowReview(false); setViewHold(false); };
  const themeLabel = theme.mode === 'system' ? `System (${theme.resolved})` : theme.mode === 'light' ? 'Light' : 'Dark';
  const saveCls = { saved: 'tone-success', unsaved: 'tone-warning', saving: 'tone-neutral', error: 'tone-critical' }[save.state];

  return (
    <div className="app">
      <header className="app-header">
        <span className="brand"><b>HLD</b> Arena</span>
        <nav className="nav-seg" aria-label="Views">
          <button aria-pressed={!showProgress} onClick={() => setShowProgress(false)}>Practice</button>
          <button aria-pressed={showProgress} onClick={() => setShowProgress(true)}>Progress</button>
        </nav>
        <h1>{error ?? iv?.title ?? 'Loading…'}</h1>
        <span title={save.msg} className={`small ${saveCls}`}>{saveText}</span>
        <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 18, minWidth: 64, textAlign: 'right' }}>{shown}</span>
        <button className="btn" disabled={!iv || locked} onClick={toggleTimer}>{running ? 'Pause' : timer.accumulatedMs > 0 ? 'Resume' : 'Start'}</button>
        <button className="btn" disabled={!iv || locked} onClick={() => { if (!locked) void flush(); }}>Save</button>
        <button className="btn" disabled={!iv || locked} onClick={() => void onExportPng()}>Export PNG</button>
        <button className="btn" disabled={!iv || locked} onClick={() => void onExportJson()}>Export JSON</button>
        <button className="btn" disabled={!iv || locked} onClick={openPicker} aria-haspopup="dialog">New Question</button>
        {review && <button className="btn" onClick={() => { setShowReview(true); setViewHold(true); }}>Review{reviewActive ? '…' : review.score !== null ? ` (${review.score})` : ''}</button>}
        <button className="btn primary" disabled={!iv || locked} onClick={() => void onSubmit()}>Submit &amp; Review</button>
        <button className="btn" aria-pressed={showTrainer} onClick={() => setShowTrainer((v) => !v)} title="AI Trainer: on-demand hints">
          <CapIcon /> {showTrainer ? 'Hide Trainer' : 'Show Trainer'}
        </button>
        <button className="btn" onClick={theme.cycle} aria-label="Change theme" title="Change theme">{themeLabel}</button>
      </header>
      {notice && (
        <div className="app-notice">
          {notice} <button className="btn sm" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      <div className="workarea">
        <div className="canvas-pane">
          {/* The canvas stays mounted underneath the report and beside the trainer, so editor state is never lost. */}
          {viewHold && !showReview && !ix.busy && (
            <div className="view-banner">Viewing the submitted design (read-only).
              <button className="btn sm primary" onClick={improve}>Improve Design</button></div>
          )}
          {iv && (
            <Excalidraw
              key={iv.id}
              theme={theme.resolved}
              viewModeEnabled={ix.canvasViewOnly || switching}
              excalidrawAPI={(api) => { apiRef.current = api as unknown as SceneApi | null; apiIv.current = api ? iv.id : null; }}
              initialData={{ elements: iv.elements as never, appState: iv.appState as never, files: iv.files as never }}
              onChange={(els, appState) => {
                const sig = signature(els as readonly El[], appState as unknown as Record<string, unknown>);
                if (sig !== lastSig.current) {
                  lastSig.current = sig; markDirty();
                  setDraftSig((prev) => { const n = elementsSig(els as readonly El[]); return n === prev ? prev : n; });
                }
              }}
            />
          )}
        </div>
        {showTrainer && (
          <TrainerSidebar
            state={trainer} selectedId={trSelected} requesting={trRequesting} locked={ix.busy} error={trError} notice={trNotice}
            requestSigs={requestSigs.current} currentSig={draftSig}
            onAuthorize={() => void setTrainerAuth(true)} onRevoke={() => void setTrainerAuth(false)}
            onRequest={(a) => void requestTrainer(a)} onCancel={() => void cancelTrainer()}
            onSelect={setTrSelected} onClose={() => setShowTrainer(false)}
          />
        )}
        {review && showReview && iv && (
          <ReportView
            title={iv.title}
            review={review}
            themeLabel={themeLabel}
            onToggleTheme={theme.cycle}
            onBackToCanvas={() => setShowReview(false)}
            onImprove={improve}
            onNewInterview={openPicker}
            onCancel={() => void onCancel()}
            onRetry={() => void onRetry()}
          />
        )}
        {/* Read-only overlay; the canvas, timer and any running review stay mounted underneath. Remounts (and refetches) each time it opens. */}
        {showProgress && <ProgressView onStart={async (id) => { await begin({ kind: 'question', questionId: id }, 'page'); }} />}
        {pickerOpen && (
          <QuestionPicker
            questions={bank} tracks={tracks} track={track} onTrack={(t) => { setTrack(t); saveTrack(t); }}
            busy={working} message={pickerMsg}
            onStartQuestion={(id) => void begin({ kind: 'question', questionId: id }, 'picker')}
            onStartRandom={() => void begin({ kind: 'random', track }, 'picker')}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
