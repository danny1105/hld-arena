import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Question } from '../content/questions';
import { computeProgress, type ProgressRecords } from '../src/shared/progress';
import {
  chartGeometry, coverageSegments, dateAxis, describeChart, filterRows, fmtDelta, fmtScore, NO_FILTER, scoreTone, sortRows,
  type ChartPoint, type QuestionProgress,
} from '../src/web/progress/model';
import { AttemptBlock, ProgressView, QuestionDetail } from '../src/web/progress/ProgressView';
import { ScoreChart } from '../src/web/progress/ScoreChart';

const bank: Omit<Question, 'problem'>[] = [
  { id: 'a', title: 'Alpha', category: 'Infra', difficulty: 'easy', tracks: ['big-tech'] },
  { id: 'b', title: 'Beta', category: 'Infra', difficulty: 'medium', tracks: ['big-tech', 'india'] },
  { id: 'c', title: 'Gamma', category: 'Search', difficulty: 'hard', tracks: ['ai-labs'] },
  { id: 'd', title: 'Delta', category: 'Search', difficulty: 'hard', tracks: ['ai-labs', 'india'] },
];
const day = (n: number) => `2026-02-${String(n).padStart(2, '0')}T09:00:00.000Z`;
const records = (): ProgressRecords => ({
  questions: bank.map(({ id, title, category, difficulty }) => ({ id, title, category, difficulty })),
  interviews: [
    { id: 'i1', questionId: 'a', createdAt: day(1), updatedAt: day(1), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
    { id: 'i2', questionId: 'a', createdAt: day(3), updatedAt: day(3), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
    { id: 'i3', questionId: 'b', createdAt: day(2), updatedAt: day(2), hasDrawing: true, submissionCount: 1, assistedInteractions: 1 },
    { id: 'i4', questionId: 'c', createdAt: day(4), updatedAt: day(4), hasDrawing: true, submissionCount: 0, assistedInteractions: 0 },
  ],
  submissions: [
    { id: 's1', interviewId: 'i1', createdAt: day(1), assistance: 'independent', hintsUsed: 0 },
    { id: 's2', interviewId: 'i2', createdAt: day(3), assistance: 'independent', hintsUsed: 0 },
    { id: 's3', interviewId: 'i3', createdAt: day(2), assistance: 'assisted', hintsUsed: 1 },
  ],
  evaluations: [
    { id: 'e1', submissionId: 's1', interviewId: 'i1', createdAt: day(1), completedAt: day(1), score: 55, verdict: 'Borderline', rubricVersion: 'staff.v1', summary: 'First try', dimensions: null },
    { id: 'e2', submissionId: 's2', interviewId: 'i2', createdAt: day(3), completedAt: day(3), score: 78, verdict: 'Lean Hire', rubricVersion: 'staff.v1', summary: 'Better second time', dimensions: [{ id: 'requirements', score: 9, applicable: true }] },
    { id: 'e3', submissionId: 's3', interviewId: 'i3', createdAt: day(2), completedAt: day(2), score: 91, verdict: 'Strong Hire', rubricVersion: 'staff.v1', summary: 'Great', dimensions: null },
  ],
});
const rows = () => computeProgress(records(), bank).questions;
const titles = (r: QuestionProgress[]) => r.map((q) => q.title);

describe('progress filtering and sorting', () => {
  it('filters by status, difficulty, category and track, and combines filters', () => {
    const r = rows();
    expect(titles(filterRows(r, { ...NO_FILTER, status: 'completed' }))).toEqual(['Alpha', 'Beta']);
    expect(titles(filterRows(r, { ...NO_FILTER, status: 'attempted' }))).toEqual(['Gamma']);
    expect(titles(filterRows(r, { ...NO_FILTER, status: 'unattempted' }))).toEqual(['Delta']);
    expect(titles(filterRows(r, { ...NO_FILTER, difficulty: 'hard' }))).toEqual(['Gamma', 'Delta']);
    expect(titles(filterRows(r, { ...NO_FILTER, category: 'Infra' }))).toEqual(['Alpha', 'Beta']);
    expect(titles(filterRows(r, { ...NO_FILTER, track: 'india' }))).toEqual(['Beta', 'Delta']);
    expect(titles(filterRows(r, { ...NO_FILTER, track: 'india', status: 'unattempted' }))).toEqual(['Delta']);
    expect(filterRows(r, { ...NO_FILTER, track: 'hft' })).toEqual([]);
    expect(filterRows(r, NO_FILTER)).toHaveLength(4);
  });

  it('keeps unattempted questions visible with unavailable scores', () => {
    const delta = rows().find((q) => q.title === 'Delta')!;
    expect(delta).toMatchObject({ status: 'unattempted', latestScore: null, bestScore: null });
    expect(fmtScore(delta.latestScore)).toBe('—');
    expect(fmtDelta(delta.improvement)).toBe('—');
  });

  it('sorts by score, attempts and date; missing values always sort last', () => {
    const r = rows();
    expect(titles(sortRows(r, 'latestScore', 'desc'))).toEqual(['Beta', 'Alpha', 'Delta', 'Gamma']);
    expect(titles(sortRows(r, 'latestScore', 'asc'))).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(titles(sortRows(r, 'bestScore', 'desc'))).toEqual(['Beta', 'Alpha', 'Delta', 'Gamma']);
    expect(titles(sortRows(r, 'attempts', 'desc'))).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
    expect(titles(sortRows(r, 'improvement', 'desc'))[0]).toBe('Alpha');
    expect(titles(sortRows(r, 'lastActivity', 'desc'))).toEqual(['Gamma', 'Alpha', 'Beta', 'Delta']);
    expect(titles(sortRows(r, 'lastActivity', 'asc'))).toEqual(['Beta', 'Alpha', 'Gamma', 'Delta']);
    expect(titles(sortRows(r, 'difficulty', 'desc'))).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha']);
    expect(titles(sortRows(r, 'title', 'desc'))).toEqual(['Gamma', 'Delta', 'Beta', 'Alpha']);
    expect(titles(r)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']); // input is not mutated
  });
});

describe('progress chart helpers', () => {
  it('maps scores into the box, centres a single point and clamps out-of-range values', () => {
    const g = chartGeometry([0, 100], 100, 50, 10);
    expect(g.points).toEqual([{ x: 10, y: 40 }, { x: 90, y: 10 }]);
    expect(g.path).toBe('M10.0 40.0 L90.0 10.0');
    expect(chartGeometry([50], 100, 50, 10).points).toEqual([{ x: 50, y: 25 }]);
    expect(chartGeometry([150, -5], 100, 50, 10).points.map((p) => p.y)).toEqual([10, 40]);
    expect(chartGeometry([], 100, 50).path).toBe('');
  });
  it('coverage segments add up to 100 and tolerate an empty bank', () => {
    const o = computeProgress(records(), bank).overview;
    const s = coverageSegments(o);
    expect(s).toEqual({ completed: 50, inProgress: 25, unattempted: 25 });
    expect(coverageSegments({ totalQuestions: 0, completedQuestions: 0, inProgressQuestions: 0, unattemptedQuestions: 0 })).toEqual({ completed: 0, inProgress: 0, unattempted: 0 });
  });
  it('tones missing scores as neutral, not critical', () => {
    expect(scoreTone(null)).toBe('neutral');
    expect(scoreTone(90)).toBe('success');
    expect(scoreTone(10)).toBe('critical');
  });
});

describe('ProgressView rendering', () => {
  it('shows summary metrics and the completion-is-not-mastery note', () => {
    const html = renderToStaticMarkup(<ProgressView report={computeProgress(records(), bank)} />);
    expect(html).toContain('Questions in bank');
    expect(html).toMatch(/Completed<\/div><div class="stat-value tone-success">2</);
    expect(html).toContain('50%');
    expect(html).toContain('Independent / assisted');
    expect(html).toContain('3 / 1'); // i1, i2 and the drawing-only i4 are independent; i3 used the trainer
    expect(html).toContain('not proficiency');
    expect(html).toContain('Unattempted');
    expect(html).toContain('Delta'); // unattempted questions stay listed
  });

  it('renders an empty history with unavailable scores and empty chart states', () => {
    const empty = computeProgress({ ...records(), interviews: [], submissions: [], evaluations: [] }, bank);
    const html = renderToStaticMarkup(<ProgressView report={empty} />);
    expect(html).toContain('No evaluations yet');
    expect(html).toContain('no comparable scores yet');
    expect(html).not.toContain('<svg class="chart"');
    expect(html).toContain('0%');
  });

  it('draws the trend once there are two comparable evaluations', () => {
    const html = renderToStaticMarkup(<ProgressView report={computeProgress(records(), bank)} />);
    expect(html).toContain('<svg class="chart"');
    expect(html).toContain('Evaluation scores over time');
  });

  it('lists questions that left the bank in their own section', () => {
    const r = records();
    r.interviews.push({ id: 'i9', questionId: 'gone', createdAt: day(5), updatedAt: day(5), hasDrawing: true, submissionCount: 0, assistedInteractions: 0 });
    r.questions.push({ id: 'gone', title: 'Removed Question', category: 'Legacy', difficulty: 'hard' });
    const html = renderToStaticMarkup(<ProgressView report={computeProgress(r, bank)} />);
    expect(html).toContain('No longer in the question bank');
    expect(html).toContain('Removed Question');
    expect(html).toContain('1 on questions no longer in the bank');
  });
});

// ---- assistance-aware presentation, chart geometry/accessibility, invalid-score notice ---------------

const pt = (score: number, d: number, assistance: ChartPoint['assistance'] = 'independent', label = `Q${d}`): ChartPoint => ({ score, at: day(d), label, assistance });

describe('chart helpers', () => {
  it('lays out scores in real pixels with per-side padding', () => {
    const g = chartGeometry([0, 100], 100, 60, { l: 20, r: 10, t: 5, b: 15 });
    expect(g.points).toEqual([{ x: 20, y: 45 }, { x: 90, y: 5 }]);
    expect(chartGeometry([40], 100, 60, { l: 20, r: 10, t: 5, b: 15 }).points[0]!.x).toBe(55); // a single point is centred
  });
  it('labels the first and last date, and only one label for one point or repeated dates', () => {
    expect(dateAxis([])).toEqual([]);
    expect(dateAxis([pt(50, 3)])).toEqual([{ index: 0, text: expect.any(String), anchor: 'middle' }]);
    expect(dateAxis([pt(50, 3), pt(60, 3)])).toHaveLength(1);
    const two = dateAxis([pt(50, 3), pt(60, 9)]);
    expect(two.map((a) => [a.index, a.anchor])).toEqual([[0, 'start'], [1, 'end']]);
    expect(two[0]!.text).not.toBe(two[1]!.text);
  });
  it('describes a chart in words, including the assistance mix', () => {
    const text = describeChart([pt(50, 1), pt(70, 2, 'assisted'), pt(80, 3, 'unknown')], 'Scores');
    expect(text).toContain('3 evaluations');
    expect(text).toContain('1 independent, 1 assisted (hints used), 1 assistance not recorded');
    expect(text).toContain('latest 80');
    expect(describeChart([], 'Scores')).toBe('Scores: no evaluations');
  });
});

describe('ScoreChart', () => {
  const html = (points: ChartPoint[]) => renderToStaticMarkup(<ScoreChart points={points} label="Scores" />);

  it('distinguishes assistance by marker shape (not colour alone) with a matching legend', () => {
    const h = html([pt(50, 1), pt(70, 2, 'assisted'), pt(60, 3, 'unknown')]);
    expect(h).toContain('<circle'); // independent: filled circle
    expect(h).toContain('<polygon'); // assisted: diamond
    expect(h).toMatch(/<rect[^>]*stroke-dasharray/); // not recorded: dashed square
    expect(h).toContain('aria-label="Marker legend"');
    for (const t of ['Independent', 'Assisted (hints used)', 'Not recorded']) expect(h).toContain(t);
  });
  it('legend lists only the kinds present', () => {
    const h = html([pt(50, 1), pt(60, 2)]);
    expect(h).toContain('Independent');
    expect(h).not.toContain('Assisted (hints used)');
  });
  it('does not stretch: real pixel size, default aspect ratio, readable text', () => {
    const h = html([pt(50, 1), pt(60, 2)]);
    expect(h).not.toContain('preserveAspectRatio');
    expect(h).toMatch(/<svg class="chart" width="\d+" height="\d+" viewBox="0 0 \d+ \d+"/);
    expect(h).toContain('font-size="11"');
  });
  it('exposes score and assistance as text, not only as hover tooltips', () => {
    const h = html([pt(50, 1), pt(72.5, 4, 'assisted', 'Attempt 2')]);
    expect(h).toContain('<details class="chart-data">');
    expect(h).toContain('<td>Attempt 2</td>');
    expect(h).toContain('<td>72.5</td><td>Assisted</td>');
    expect(h).toContain('aria-label="Scores: 2 evaluations');
  });
  it('handles an empty history, a single point and repeated dates', () => {
    expect(html([])).toContain('No evaluations to chart');
    const one = html([pt(80, 2)]);
    expect(one).toContain('<circle');
    expect(one).not.toContain('<path');
    const dateLabels = (h: string) => h.match(/<text [^>]*text-anchor="(?:start|middle|end)"[^>]*>[^<]*\d{4}<\/text>/g) ?? [];
    expect(dateLabels(html([pt(50, 2), pt(60, 2)]))).toHaveLength(1); // repeated date: one label
    expect(dateLabels(html([pt(50, 2), pt(60, 9)]))).toHaveLength(2); // first and last
  });
});

describe('independent-only presentation', () => {
  // Alpha: independent 50, assisted 90, independent 60; Beta: independent only; Gamma: assisted only.
  const mixed = (): ProgressRecords => ({
    questions: bank.map(({ id, title, category, difficulty }) => ({ id, title, category, difficulty })),
    interviews: [
      { id: 'a1', questionId: 'a', createdAt: day(1), updatedAt: day(1), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
      { id: 'a2', questionId: 'a', createdAt: day(2), updatedAt: day(2), hasDrawing: true, submissionCount: 1, assistedInteractions: 1 },
      { id: 'a3', questionId: 'a', createdAt: day(3), updatedAt: day(3), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
      { id: 'b1', questionId: 'b', createdAt: day(4), updatedAt: day(4), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
      { id: 'c1', questionId: 'c', createdAt: day(5), updatedAt: day(5), hasDrawing: true, submissionCount: 1, assistedInteractions: 2 },
    ],
    submissions: [
      { id: 'as1', interviewId: 'a1', createdAt: day(1), assistance: 'independent', hintsUsed: 0 },
      { id: 'as2', interviewId: 'a2', createdAt: day(2), assistance: 'assisted', hintsUsed: 1 },
      { id: 'as3', interviewId: 'a3', createdAt: day(3), assistance: 'independent', hintsUsed: 0 },
      { id: 'bs1', interviewId: 'b1', createdAt: day(4), assistance: 'independent', hintsUsed: 0 },
      { id: 'cs1', interviewId: 'c1', createdAt: day(5), assistance: 'assisted', hintsUsed: 2 },
    ],
    evaluations: [
      { id: 'ae1', submissionId: 'as1', interviewId: 'a1', createdAt: day(1), completedAt: day(1), score: 50, verdict: 'Lean No Hire', rubricVersion: 'staff.v1', summary: null, dimensions: null },
      { id: 'ae2', submissionId: 'as2', interviewId: 'a2', createdAt: day(2), completedAt: day(2), score: 90, verdict: 'Strong Hire', rubricVersion: 'staff.v1', summary: null, dimensions: null },
      { id: 'ae3', submissionId: 'as3', interviewId: 'a3', createdAt: day(3), completedAt: day(3), score: 60, verdict: 'Borderline', rubricVersion: 'staff.v1', summary: null, dimensions: null },
      { id: 'be1', submissionId: 'bs1', interviewId: 'b1', createdAt: day(4), completedAt: day(4), score: 80, verdict: 'Hire', rubricVersion: 'staff.v1', summary: null, dimensions: null },
      { id: 'ce1', submissionId: 'cs1', interviewId: 'c1', createdAt: day(5), completedAt: day(5), score: 70, verdict: 'Lean Hire', rubricVersion: 'staff.v1', summary: null, dimensions: null },
    ],
  });

  it('sorts the Change column by independent change, not overall change', () => {
    // Alpha: independent 50 -> 60 (+10) with an assisted 90 between; Beta: independent 80 then 60 (-20); Gamma: assisted only.
    const recs = mixed();
    recs.interviews.push({ id: 'b2', questionId: 'b', createdAt: day(6), updatedAt: day(6), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 });
    recs.submissions.push({ id: 'bs2', interviewId: 'b2', createdAt: day(6), assistance: 'independent', hintsUsed: 0 });
    recs.evaluations.push({ id: 'be2', submissionId: 'bs2', interviewId: 'b2', createdAt: day(6), completedAt: day(6), score: 60, verdict: null, rubricVersion: 'staff.v1', summary: null, dimensions: null });
    const rows = computeProgress(recs, bank).questions;
    expect(rows.find((q) => q.id === 'a')).toMatchObject({ improvement: 10, independentImprovement: 10 });
    expect(rows.find((q) => q.id === 'b')).toMatchObject({ independentImprovement: -20 });
    expect(rows.find((q) => q.id === 'c')).toMatchObject({ independentImprovement: null }); // assisted only
    expect(sortRows(rows, 'improvement', 'desc').map((q) => q.title)).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(sortRows(rows, 'improvement', 'asc').map((q) => q.title)).toEqual(['Beta', 'Alpha', 'Delta', 'Gamma']); // unavailable values stay last

    // Overall and independent change diverge once the last independent attempt is gone: sorting follows the independent one.
    const diverged = mixed();
    diverged.interviews = diverged.interviews.filter((i) => i.id !== 'a3'); diverged.evaluations = diverged.evaluations.filter((e) => e.id !== 'ae3');
    expect(computeProgress(diverged, bank).questions.find((q) => q.id === 'a')).toMatchObject({ improvement: 40, independentImprovement: null });
  });

  it('shows the overall and independent-only averages side by side, with labelled columns', () => {
    const h = renderToStaticMarkup(<ProgressView report={computeProgress(mixed(), bank)} />);
    expect(h).toContain('Avg latest score (all)');
    expect(h).toContain('Independent only: <strong class="tone-');
    expect(h).toContain('Latest (all)');
    expect(h).toContain('Best (all)');
    expect(h).toContain('Indep. change');
    expect(h).toContain('Latest and Best include assisted attempts');
  });
  it('says so when there is not enough independent evaluation history', () => {
    const none = computeProgress({ ...mixed(), interviews: [], submissions: [], evaluations: [] }, bank);
    expect(renderToStaticMarkup(<ProgressView report={none} />)).toContain('not enough independent evaluations');
    const m = mixed();
    const assistedOnly = {
      ...m, interviews: m.interviews.filter((i) => i.id === 'c1'), submissions: m.submissions.filter((x) => x.interviewId === 'c1'),
      evaluations: m.evaluations.filter((e) => e.interviewId === 'c1'),
    };
    const h = renderToStaticMarkup(<ProgressView report={computeProgress(assistedOnly, bank)} />);
    expect(h).toContain('not enough independent evaluations');
    expect(h).toContain('70'); // the overall (assisted) score is still shown
  });
  it('keeps assisted scores visible and labelled in the table and the attempt history', () => {
    const report = computeProgress(mixed(), bank);
    const h = renderToStaticMarkup(<ProgressView report={report} />);
    expect(h).toMatch(/70<span class="badge tone-neutral"[^>]*>assisted<\/span>/); // Gamma: latest score came from an assisted attempt
    const detail = renderToStaticMarkup(<QuestionDetail q={report.questions.find((q) => q.id === 'a')!} onOpen={() => undefined} />);
    expect(detail).toContain('Independent change: </strong><span class="tone-success">+10</span>');
    expect(detail).toContain('Overall change, including assisted and not-recorded attempts');
    expect(detail).toContain('Assisted');
    expect(detail).toContain('<polygon'); // the assisted attempt is plotted with its own marker
  });
  it('renders zero and negative independent change rather than hiding them', () => {
    const base = mixed();
    const zero = { ...base, evaluations: base.evaluations.map((e) => (e.id === 'ae3' ? { ...e, score: 50 } : e)) };
    const z = renderToStaticMarkup(<QuestionDetail q={computeProgress(zero, bank).questions[0]!} onOpen={() => undefined} />);
    expect(z).toContain('<span class="tone-neutral">0</span>');
    const neg = { ...base, evaluations: base.evaluations.map((e) => (e.id === 'ae3' ? { ...e, score: 35 } : e)) };
    const n = renderToStaticMarkup(<QuestionDetail q={computeProgress(neg, bank).questions[0]!} onOpen={() => undefined} />);
    expect(n).toContain('<span class="tone-critical">-15</span>');
  });
  it('explains missing independent history on the question', () => {
    const one = { ...mixed(), interviews: mixed().interviews.slice(0, 2), submissions: mixed().submissions.slice(0, 2), evaluations: mixed().evaluations.slice(0, 2) };
    const d = renderToStaticMarkup(<QuestionDetail q={computeProgress(one, bank).questions[0]!} onOpen={() => undefined} />);
    expect(d).toContain('not enough independent history');
    expect(d).toContain('(needs 2)');
  });
});

describe('attempt labels and invalid scores', () => {
  it('labels the attempt date as when the question was drawn', () => {
    const q = computeProgress(records(), bank).questions[0]!;
    const h = renderToStaticMarkup(<AttemptBlock a={q.attemptHistory[0]!} onOpen={() => undefined} />);
    expect(h).toContain('Question drawn');
    expect(h).toContain('not necessarily when you began drawing');
  });
  it('shows a small notice and keeps invalid records visible in the history', () => {
    const r = records();
    r.evaluations.push({ id: 'bad', submissionId: 's1', interviewId: 'i1', createdAt: day(6), completedAt: day(6), score: 150, verdict: null, rubricVersion: 'staff.v1', summary: null, dimensions: null });
    const report = computeProgress(r, bank);
    const h = renderToStaticMarkup(<ProgressView report={report} />);
    expect(h).toContain('1 completed evaluation record has a missing or out-of-range score and is excluded from every figure');
    expect(renderToStaticMarkup(<ProgressView report={computeProgress(records(), bank)} />)).not.toContain('excluded from every figure');
    const hist = renderToStaticMarkup(<QuestionDetail q={report.questions.find((q) => q.id === 'a')!} onOpen={() => undefined} />);
    expect(hist).toContain('Invalid score, excluded');
    expect(hist).toContain('score outside 0 to 100 (stored 150)');
    expect(hist).toContain('The stored record is unchanged');
    expect(report.questions.find((q) => q.id === 'a')).toMatchObject({ evaluations: 2, latestScore: 78 }); // the valid history is unaffected
  });
});
