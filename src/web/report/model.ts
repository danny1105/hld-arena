// Pure view-model helpers for the report page (no React), so they are easy to test.
import { CATEGORIES, TARGET_LEVEL } from '../../review/rubric';
import type { Report, ReviewView } from './types';

export type Tone = 'success' | 'warning' | 'critical' | 'neutral';
export const TARGET = TARGET_LEVEL;

export function verdictTone(verdict: string | null): Tone {
  if (verdict === 'Strong Hire' || verdict === 'Hire') return 'success';
  if (verdict === 'Lean Hire' || verdict === 'Borderline') return 'warning';
  if (verdict) return 'critical';
  return 'neutral';
}
export const pctTone = (pct: number): Tone => (pct >= 80 ? 'success' : pct >= 55 ? 'warning' : 'critical');

/** SVG ring geometry: r=44 on a 106px box. */
export const RING_R = 44;
export function ringDash(score: number) {
  const c = 2 * Math.PI * RING_R;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  return { circumference: c, dash: c * pct, gap: c - c * pct };
}

export interface CategoryRow { id: string; name: string; max: number; score: number | null; applicable: boolean; pct: number; tone: Tone; explanation: string }
export function categoryRows(report: Report): CategoryRow[] {
  return CATEGORIES.map((c) => {
    const s = report.categoryScores.find((x) => x.id === c.id);
    const applicable = !!s && s.applicable && s.score !== null;
    const score = applicable ? s!.score : null;
    const pct = score === null ? 0 : (score / c.max) * 100;
    return { id: c.id, name: c.name, max: c.max, score, applicable, pct, tone: score === null ? 'neutral' : pctTone(pct), explanation: s?.explanation ?? '' };
  });
}

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type SeverityFilterValue = 'all' | Severity;
type Finding = Report['findings'][number];

export const severityCounts = (findings: readonly Finding[]) => {
  const out: Record<SeverityFilterValue, number> = { all: findings.length, critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) out[f.severity]++;
  return out;
};
/** Stable: most severe first, original order within a severity. */
export const sortFindings = (findings: readonly Finding[]) =>
  [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
export const filterFindings = (findings: readonly Finding[], f: SeverityFilterValue) =>
  sortFindings(findings).filter((x) => f === 'all' || x.severity === f);
export const priorityFindings = (findings: readonly Finding[], n = 3) =>
  sortFindings(findings).filter((f) => f.severity === 'critical' || f.severity === 'high').slice(0, n);

export const classificationLabel = (c: string) => ({ confirmed_flaw: 'Confirmed flaw', missing_consideration: 'Missing consideration', ambiguity: 'Ambiguity' } as Record<string, string>)[c] ?? c;

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}
export function formatCost(c: ReviewView['cost']): string {
  return c.usd === null ? 'Unknown' : `$${c.usd.toFixed(4)}${c.kind === 'provider' ? '' : ` (${c.kind})`}`;
}
export function tokenLines(u: ReviewView['usage']): { label: string; value: string }[] {
  if (!u) return [{ label: 'Tokens', value: 'Not reported' }];
  const n = (v: number | undefined) => (v === undefined ? null : v.toLocaleString('en-US'));
  return ([['Input tokens', n(u.inputTokens)], ['Output tokens', n(u.outputTokens)], ['Cache read tokens', n(u.cacheReadTokens)], ['Cache write tokens', n(u.cacheCreationTokens)]] as const)
    .filter(([, v]) => v !== null).map(([label, value]) => ({ label, value: value! }));
}
export const modelLabel = (r: Pick<ReviewView, 'model' | 'effort'>) => `${r.model[0]?.toUpperCase() ?? ''}${r.model.slice(1)} · ${r.effort[0]?.toUpperCase() ?? ''}${r.effort.slice(1)}`;

export const copyQuestionsText = (qs: readonly string[]) => qs.map((q, i) => `${i + 1}. ${q}`).join('\n');
export const pad2 = (n: number) => String(n).padStart(2, '0');

export const TABS = ['overview', 'findings', 'architecture', 'questions', 'improvements'] as const;
export type Tab = (typeof TABS)[number];
export function tabLabels(report: Report): Record<Tab, string> {
  return {
    overview: 'Overview', findings: `Findings · ${report.findings.length}`, architecture: 'Architecture',
    questions: `Follow-up questions · ${report.followUpQuestions.length}`, improvements: 'Improvement plan',
  };
}

export interface AssistanceInfo {
  classification: 'independent' | 'assisted'; hintsUsed: number; totalInteractions: number;
  depthDistribution: Record<string, number>; topics: string[]; costUsd: number | null; costKnownFor: number;
}
/** Display line for the submission-time assistance snapshot (separate from, and never affecting, the score). */
export function assistanceLabel(a: AssistanceInfo | null | undefined): string {
  if (!a) return 'Assistance not recorded';
  if (a.classification === 'independent') return 'Independent attempt · No AI assistance';
  const checks = a.totalInteractions - a.hintsUsed;
  return `Assisted attempt · ${a.hintsUsed} hint${a.hintsUsed === 1 ? '' : 's'} used${checks > 0 ? ` · ${checks} direction check${checks === 1 ? '' : 's'}` : ''}`;
}
export function assistanceDetails(a: AssistanceInfo | null | undefined): [string, string][] {
  if (!a || a.classification === 'independent') return [];
  const d = a.depthDistribution;
  return [
    ['Hint depths', `L1 ${d['1'] ?? 0} · L2 ${d['2'] ?? 0} · L3 ${d['3'] ?? 0}`],
    ['Topics explored', a.topics.length ? a.topics.join(', ') : '—'],
    ['Trainer cost', a.costUsd === null ? 'Unknown' : `$${a.costUsd.toFixed(4)}${a.costKnownFor < a.totalInteractions ? ' (partial)' : ''}`],
  ];
}
