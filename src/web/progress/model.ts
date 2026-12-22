// Pure view-model helpers for the Progress tab (no React), so they are easy to test.
import type { AssistClass, ProgressStatus, QuestionProgress } from '../../shared/progress';
import { pctTone, type Tone } from '../report/model';

export type { ProgressReport, QuestionProgress, ProgressStatus, AttemptItem, EvaluationItem } from '../../shared/progress';

export const STATUS_LABEL: Record<ProgressStatus, string> = { unattempted: 'Unattempted', attempted: 'In progress', completed: 'Completed' };
export const STATUS_TONE: Record<ProgressStatus, Tone> = { unattempted: 'neutral', attempted: 'warning', completed: 'success' };
export const ASSIST_LABEL: Record<AssistClass, string> = { independent: 'Independent', assisted: 'Assisted', unknown: 'Not recorded' };

/** Missing scores are shown as unavailable, never as zero. */
export const fmtScore = (s: number | null | undefined) => (s === null || s === undefined ? '—' : String(Math.round(s * 10) / 10));
export const scoreTone = (s: number | null): Tone => (s === null ? 'neutral' : pctTone(s));
export const fmtDelta = (d: number | null) => (d === null ? '—' : `${d > 0 ? '+' : ''}${Math.round(d * 10) / 10}`);
export const deltaTone = (d: number | null): Tone => (d === null || d === 0 ? 'neutral' : d > 0 ? 'success' : 'critical');
export const fmtDate = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
export const fmtDateTime = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// ---- filtering and sorting --------------------------------------------------------------------

export interface RowFilter { status: 'all' | ProgressStatus; difficulty: string; category: string; track: string }
export const NO_FILTER: RowFilter = { status: 'all', difficulty: 'all', category: 'all', track: 'all' };

export function filterRows(rows: readonly QuestionProgress[], f: RowFilter): QuestionProgress[] {
  return rows.filter((q) =>
    (f.status === 'all' || q.status === f.status) &&
    (f.difficulty === 'all' || q.difficulty === f.difficulty) &&
    (f.category === 'all' || q.category === f.category) &&
    (f.track === 'all' || q.tracks.includes(f.track)));
}

export type SortKey = 'title' | 'difficulty' | 'status' | 'attempts' | 'latestScore' | 'bestScore' | 'improvement' | 'lastActivity';
export type SortDir = 'asc' | 'desc';
export const SORT_LABEL: Record<SortKey, string> = {
  title: 'Question', difficulty: 'Difficulty', status: 'Status', attempts: 'Attempts', latestScore: 'Latest (all)', bestScore: 'Best (all)', improvement: 'Indep. change', lastActivity: 'Last activity',
};
const RANK = {
  difficulty: (q: QuestionProgress) => ['easy', 'medium', 'hard'].indexOf(q.difficulty),
  status: (q: QuestionProgress) => ['unattempted', 'attempted', 'completed'].indexOf(q.status),
};

/** Stable sort; rows with no value for the key always sort last, in either direction. Ties fall back to the title. */
export function sortRows(rows: readonly QuestionProgress[], key: SortKey, dir: SortDir): QuestionProgress[] {
  const val = (q: QuestionProgress): string | number | null =>
    key === 'title' ? q.title.toLowerCase() : key === 'difficulty' ? RANK.difficulty(q) : key === 'status' ? RANK.status(q)
      : key === 'attempts' ? q.attempts : key === 'lastActivity' ? q.lastActivity : key === 'improvement' ? q.independentImprovement : q[key];
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === null && y === null) return a.title.localeCompare(b.title);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -sign : x > y ? sign : 0) || a.title.localeCompare(b.title);
  });
}

export const filterOptions = (rows: readonly QuestionProgress[]) => ({
  categories: [...new Set(rows.map((q) => q.category))].sort(),
});

// ---- charts -----------------------------------------------------------------------------------

export interface ChartGeometry { points: { x: number; y: number }[]; path: string }
export type ChartPad = number | { l: number; r: number; t: number; b: number };
/** Maps 0-100 scores onto an SVG box, in real pixels (no stretching). A single point is centred. */
export function chartGeometry(scores: readonly number[], w: number, h: number, pad: ChartPad = 12): ChartGeometry {
  const p = typeof pad === 'number' ? { l: pad, r: pad, t: pad, b: pad } : pad;
  const iw = w - p.l - p.r, ih = h - p.t - p.b;
  const points = scores.map((s, i) => ({
    x: p.l + (scores.length === 1 ? iw / 2 : (iw * i) / (scores.length - 1)),
    y: p.t + ih * (1 - Math.max(0, Math.min(100, s)) / 100),
  }));
  return { points, path: points.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' ') };
}

export interface ChartPoint { score: number; at: string; label: string; assistance: AssistClass }
export const ASSIST_NOTE: Record<AssistClass, string> = { independent: 'independent', assisted: 'assisted (hints used)', unknown: 'assistance not recorded' };

/** Date labels under the x axis: first and last evaluation; one label when there is a single point or both share a date. */
export function dateAxis(points: readonly ChartPoint[]): { index: number; text: string; anchor: 'start' | 'middle' | 'end' }[] {
  if (points.length === 0) return [];
  const first = fmtDate(points[0]!.at), last = fmtDate(points.at(-1)!.at);
  if (points.length === 1 || first === last) return [{ index: 0, text: first, anchor: 'middle' }];
  return [{ index: 0, text: first, anchor: 'start' }, { index: points.length - 1, text: last, anchor: 'end' }];
}

/** One-sentence text alternative for a chart, so the information does not depend on hovering. */
export function describeChart(points: readonly ChartPoint[], subject: string): string {
  if (points.length === 0) return `${subject}: no evaluations`;
  const counts = (['independent', 'assisted', 'unknown'] as const).map((k) => [k, points.filter((p) => p.assistance === k).length] as const).filter(([, n]) => n > 0);
  const last = points.at(-1)!;
  return `${subject}: ${points.length} evaluation${points.length === 1 ? '' : 's'} (${counts.map(([k, n]) => `${n} ${ASSIST_NOTE[k]}`).join(', ')}), `
    + `from ${fmtDate(points[0]!.at)} to ${fmtDate(last.at)}, latest ${fmtScore(last.score)}`;
}

/** Widths (%) of the coverage bar segments; always sums to 100 when there are questions. */
export function coverageSegments(o: { totalQuestions: number; completedQuestions: number; inProgressQuestions: number; unattemptedQuestions: number }) {
  const t = o.totalQuestions || 1;
  return { completed: (o.completedQuestions / t) * 100, inProgress: (o.inProgressQuestions / t) * 100, unattempted: (o.unattemptedQuestions / t) * 100 };
}
