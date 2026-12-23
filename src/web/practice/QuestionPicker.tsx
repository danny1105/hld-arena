import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  categoriesOf, DIFF_LABEL, difficultiesOf, filterQuestions, NO_PICKER_FILTER, type BankQuestion, type PickerFilter,
} from './model';

export interface TrackOption { id: string; label: string; count: number }
interface Props {
  questions: readonly BankQuestion[];
  tracks: readonly TrackOption[];
  /** Remembered track filter ("all" or a track id); shared by both modes. */
  track: string;
  onTrack(track: string): void;
  /** A transition is in flight: controls are disabled and the dialog cannot be dismissed. */
  busy: boolean;
  /** Why the last attempt did not start (blocked, save failed...), shown inside the dialog. */
  message: string | null;
  onStartQuestion(questionId: string): void;
  onStartRandom(): void;
  onClose(): void;
}

/**
 * Two explicit ways to start a question. "Choose question" (targeted) is the default.
 * Browsing, searching and selecting only change local state: nothing is created until Start Practice
 * (or Draw random question) is pressed.
 */
export function QuestionPicker(p: Props) {
  const [mode, setMode] = useState<'choose' | 'random'>('choose');
  const [filter, setFilter] = useState<PickerFilter>({ ...NO_PICKER_FILTER, track: p.track });
  const [selected, setSelected] = useState<string | null>(null);
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => filterQuestions(p.questions, filter), [p.questions, filter]);
  const current = shown.find((q) => q.id === selected) ?? null; // a selection hidden by a filter is dropped
  const set = (patch: Partial<PickerFilter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    if (patch.track !== undefined) p.onTrack(patch.track);
  };
  const changeTrack = (track: string) => { set({ track }); };

  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !p.busy) p.onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [p.busy, p.onClose]);
  useEffect(() => {
    if (current) listRef.current?.querySelector<HTMLElement>(`[data-qid="${CSS.escape(current.id)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current?.id]);

  const move = (e: KeyboardEvent, delta: number) => {
    if (shown.length === 0) return;
    e.preventDefault();
    const i = current ? shown.indexOf(current) : delta > 0 ? -1 : shown.length;
    setSelected(shown[Math.min(shown.length - 1, Math.max(0, i + delta))]!.id);
  };
  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(e, 1);
    else if (e.key === 'ArrowUp') move(e, -1);
  };
  const trackLabel = p.track === 'all' ? 'All tracks' : (p.tracks.find((t) => t.id === p.track)?.label ?? p.track);
  const filtered = JSON.stringify({ ...filter, search: '' }) !== JSON.stringify({ ...NO_PICKER_FILTER, track: 'all' }) || filter.search !== '';

  const trackSelect = (
    <label className="small muted">Track{' '}
      <select className="btn sm" value={filter.track} disabled={p.busy} aria-label="Track filter" onChange={(e) => changeTrack(e.target.value)}>
        <option value="all">All Tracks</option>
        {p.tracks.map((t) => <option key={t.id} value={t.id}>{t.label} ({t.count})</option>)}
      </select></label>
  );

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !p.busy) p.onClose(); }}>
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          <h2 id={titleId}>New question</h2>
          <button className="btn sm" onClick={p.onClose} disabled={p.busy} aria-label="Close question selector">×</button>
        </div>
        <div className="seg" role="group" aria-label="How to pick a question">
          <button aria-pressed={mode === 'choose'} onClick={() => setMode('choose')}>Choose question</button>
          <button aria-pressed={mode === 'random'} onClick={() => setMode('random')}>Random question</button>
        </div>
        {p.message && <p className="tr-stale" role="alert">{p.message}</p>}

        {mode === 'choose' ? (
          <form className="picker" onSubmit={(e) => { e.preventDefault(); if (current && !p.busy) p.onStartQuestion(current.id); }}>
            <p className="small muted">Targeted practice: pick any question in the bank, attempted or not. Nothing starts until you press Start Practice.</p>
            <input
              ref={searchRef} type="search" className="picker-search" placeholder="Search by title or category" aria-label="Search questions"
              value={filter.search} disabled={p.busy} onChange={(e) => set({ search: e.target.value })} onKeyDown={onSearchKey}
            />
            <div className="toolbar" role="group" aria-label="Filter questions">
              {trackSelect}
              <label className="small muted">Difficulty{' '}
                <select className="btn sm" value={filter.difficulty} disabled={p.busy} onChange={(e) => set({ difficulty: e.target.value })}>
                  <option value="all">All</option>{difficultiesOf(p.questions).map((d) => <option key={d} value={d}>{DIFF_LABEL[d] ?? d}</option>)}
                </select></label>
              <label className="small muted">Category{' '}
                <select className="btn sm" value={filter.category} disabled={p.busy} onChange={(e) => set({ category: e.target.value })}>
                  <option value="all">All</option>{categoriesOf(p.questions).map((c) => <option key={c} value={c}>{c}</option>)}
                </select></label>
              <span className="small muted" role="status">{shown.length} of {p.questions.length}</span>
              {filtered && <button type="button" className="btn sm" disabled={p.busy} onClick={() => { setFilter({ ...NO_PICKER_FILTER }); p.onTrack('all'); }}>Clear filters</button>}
            </div>
            <div className="picker-list" role="listbox" aria-label="Questions" ref={listRef}>
              {shown.length === 0 && <p className="empty small" style={{ padding: 10 }}>No questions match.</p>}
              {shown.map((q) => (
                <button
                  type="button" key={q.id} role="option" aria-selected={q.id === current?.id} data-qid={q.id} className="picker-row"
                  disabled={p.busy} onClick={() => setSelected(q.id)} onDoubleClick={() => { if (!p.busy) p.onStartQuestion(q.id); }}
                >
                  <span className="picker-title">{q.title}</span>
                  <span className={`badge diff-${q.difficulty}`}>{DIFF_LABEL[q.difficulty] ?? q.difficulty}</span>
                  <span className="small muted">{q.category}</span>
                </button>
              ))}
            </div>
            <div className="modal-foot">
              <span className="small muted">{current ? <>Selected: <strong>{current.title}</strong></> : 'Select a question to start.'}</span>
              <button type="button" className="btn" onClick={p.onClose} disabled={p.busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={!current || p.busy}>{p.busy ? 'Starting…' : 'Start Practice'}</button>
            </div>
          </form>
        ) : (
          <div className="picker">
            <p className="small muted">Mock interview: draws a random question from the track below, without repeats until the pool is exhausted.</p>
            <div className="toolbar">{trackSelect}<span className="small muted">Pool: {trackLabel}</span></div>
            <div className="modal-foot">
              <button className="btn" onClick={p.onClose} disabled={p.busy}>Cancel</button>
              <button className="btn primary" disabled={p.busy} onClick={p.onStartRandom}>{p.busy ? 'Starting…' : 'Draw random question'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
