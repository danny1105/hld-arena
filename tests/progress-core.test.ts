import { describe, expect, it } from 'vitest';
import type { Question } from '../content/questions';
import {
  computeProgress, type ProgressRecords, type RawEvaluation, type RawInterview, type RawSubmission,
} from '../src/shared/progress';

const bank: Omit<Question, 'problem'>[] = [
  { id: 'a', title: 'Alpha', category: 'Infra', difficulty: 'easy', tracks: ['big-tech'] },
  { id: 'b', title: 'Beta', category: 'Infra', difficulty: 'medium', tracks: ['big-tech', 'india'] },
  { id: 'c', title: 'Gamma', category: 'Search', difficulty: 'hard', tracks: ['ai-labs'] },
];
const day = (n: number) => `2026-01-${String(n).padStart(2, '0')}T10:00:00.000Z`;

const iv = (id: string, questionId: string, d: number, over: Partial<RawInterview> = {}): RawInterview => ({
  id, questionId, createdAt: day(d), updatedAt: day(d), hasDrawing: true, submissionCount: 1, assistedInteractions: 0, ...over,
});
const sub = (id: string, interviewId: string, d: number, over: Partial<RawSubmission> = {}): RawSubmission => ({
  id, interviewId, createdAt: day(d), assistance: 'independent', hintsUsed: 0, ...over,
});
const ev = (id: string, submissionId: string, interviewId: string, d: number, score: number | null, over: Partial<RawEvaluation> = {}): RawEvaluation => ({
  id, submissionId, interviewId, createdAt: day(d), completedAt: day(d), score, verdict: 'Hire', rubricVersion: 'staff.v1', summary: `summary ${id}`, dimensions: null, ...over,
});
const rec = (p: Partial<ProgressRecords> = {}): ProgressRecords => ({ interviews: [], submissions: [], evaluations: [], questions: bank.map(({ id, title, category, difficulty }) => ({ id, title, category, difficulty })), ...p });
const get = (r: ReturnType<typeof computeProgress>, id: string) => r.questions.find((q) => q.id === id)!;

describe('progress derivation', () => {
  it('handles an empty history', () => {
    const r = computeProgress(rec(), bank);
    expect(r.overview).toMatchObject({
      totalQuestions: 3, attemptedQuestions: 0, completedQuestions: 0, inProgressQuestions: 0, unattemptedQuestions: 3, remainingQuestions: 3,
      completionPct: 0, totalAttempts: 0, totalEvaluations: 0, avgLatestScore: null, scoredQuestions: 0,
      independentAttempts: 0, assistedAttempts: 0, unknownAssistanceAttempts: 0,
    });
    expect(r.questions.every((q) => q.status === 'unattempted' && q.latestScore === null && q.bestScore === null && q.lastActivity === null)).toBe(true);
    expect(r.trend).toEqual([]);
    expect(r.retired).toEqual([]);
  });

  it('does not count a merely opened/selected question as an attempt', () => {
    const r = computeProgress(rec({ interviews: [iv('i1', 'a', 1, { hasDrawing: false, submissionCount: 0 })] }), bank);
    expect(get(r, 'a')).toMatchObject({ status: 'unattempted', attempts: 0 });
    expect(r.overview).toMatchObject({ totalAttempts: 0, attemptedQuestions: 0 });
  });

  it('counts a started drawing as an attempted, not completed, question with unavailable scores', () => {
    const r = computeProgress(rec({ interviews: [iv('i1', 'a', 1, { submissionCount: 0 })] }), bank);
    expect(get(r, 'a')).toMatchObject({ status: 'attempted', attempts: 1, latestScore: null, bestScore: null, improvement: null });
    expect(r.overview).toMatchObject({ attemptedQuestions: 1, completedQuestions: 0, inProgressQuestions: 1, unattemptedQuestions: 2, totalAttempts: 1 });
  });

  it('marks one evaluated question completed and computes aggregates', () => {
    const r = computeProgress(rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 2, 72.5)] }), bank);
    expect(get(r, 'a')).toMatchObject({ status: 'completed', attempts: 1, evaluations: 1, latestScore: 72.5, bestScore: 72.5, improvement: null, lastActivity: day(2) });
    expect(r.overview).toMatchObject({ completedQuestions: 1, remainingQuestions: 2, completionPct: 33.3, avgLatestScore: 72.5, scoredQuestions: 1, totalEvaluations: 1 });
    expect(r.trend).toEqual([{ evaluationId: 'e1', questionId: 'a', title: 'Alpha', at: day(2), score: 72.5, assistance: 'independent' }]);
  });

  it('keeps unique completed questions at one across repeated attempts, and derives latest, best and improvement', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 5), iv('i3', 'a', 9)],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 5), sub('s3', 'i3', 9)],
      evaluations: [ev('e1', 's1', 'i1', 2, 50), ev('e2', 's2', 'i2', 6, 80), ev('e3', 's3', 'i3', 10, 70)],
    }), bank);
    const a = get(r, 'a');
    expect(a).toMatchObject({ attempts: 3, evaluations: 3, latestScore: 70, bestScore: 80, improvement: 20, comparableAttempts: 3 });
    expect(a.attemptHistory.map((x) => [x.number, x.score])).toEqual([[1, 50], [2, 80], [3, 70]]);
    expect(r.overview).toMatchObject({ completedQuestions: 1, attemptedQuestions: 1, totalAttempts: 3, totalEvaluations: 3, avgLatestScore: 70 });
  });

  it('treats several evaluations of one design session as one attempt', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1, { submissionCount: 2 })],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i1', 2)],
      evaluations: [ev('e1', 's1', 'i1', 1, 40), ev('e2', 's2', 'i1', 3, 65)],
    }), bank);
    const a = get(r, 'a');
    expect(a).toMatchObject({ attempts: 1, evaluations: 2, latestScore: 65, bestScore: 65, improvement: null });
    expect(a.attemptHistory[0]!.score).toBe(65);
    expect(a.attemptHistory[0]!.evaluations.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(r.overview.totalAttempts).toBe(1);
  });

  it('never invents a zero for a missing score, and does not count it as a successful evaluation', () => {
    // Changed by the approved invalid-score rule: a COMPLETED review without a valid score is no longer a successful evaluation.
    const r = computeProgress(rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 2, null)] }), bank);
    expect(get(r, 'a')).toMatchObject({ status: 'attempted', evaluations: 0, invalidEvaluations: 1, latestScore: null, bestScore: null });
    expect(r.overview).toMatchObject({ completedQuestions: 0, avgLatestScore: null, scoredQuestions: 0, excludedFromAverage: 0, invalidEvaluations: 1, totalEvaluations: 0 });
    expect(r.trend).toEqual([]);
  });

  it('does not compare scores across rubric versions', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 5), iv('i3', 'b', 3)],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 5), sub('s3', 'i3', 3)],
      evaluations: [
        ev('e1', 's1', 'i1', 2, 95, { rubricVersion: 'staff.v0' }),
        ev('e2', 's2', 'i2', 6, 60),
        ev('e3', 's3', 'i3', 4, 88, { rubricVersion: 'staff.v0' }),
      ],
    }), bank);
    expect(get(r, 'a')).toMatchObject({ latestScore: 60, bestScore: 60, improvement: null, comparableAttempts: 1, basisRubric: 'staff.v1', otherRubricEvaluations: 1 });
    expect(get(r, 'a').attemptHistory[0]!.evaluations[0]).toMatchObject({ comparable: false });
    // Beta's only evaluation is on an older rubric: completed, but kept out of the average and the trend.
    expect(get(r, 'b')).toMatchObject({ status: 'completed', latestScore: 88, basisRubric: 'staff.v0' });
    expect(r.overview).toMatchObject({ completedQuestions: 2, avgLatestScore: 60, scoredQuestions: 1, excludedFromAverage: 1 });
    expect(r.trend.map((t) => t.evaluationId)).toEqual(['e2']);
    expect(r.trendExcluded).toBe(2);
  });

  it('classifies attempts as independent, assisted or not recorded', () => {
    const r = computeProgress(rec({
      interviews: [
        iv('i1', 'a', 1), // independent snapshot
        iv('i2', 'a', 2, { assistedInteractions: 2 }), // trainer used
        iv('i3', 'b', 3, { submissionCount: 1 }), // legacy submission, no snapshot
        iv('i4', 'b', 4, { submissionCount: 0 }), // drawing only, no trainer
        iv('i5', 'c', 5), // assisted snapshot
      ],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 2, { assistance: 'assisted', hintsUsed: 2 }), sub('s3', 'i3', 3, { assistance: null, hintsUsed: null }), sub('s5', 'i5', 5, { assistance: 'assisted', hintsUsed: 1 })],
      evaluations: [ev('e2', 's2', 'i2', 3, 70)],
    }), bank);
    expect(get(r, 'a').attemptHistory.map((a) => a.assistance)).toEqual(['independent', 'assisted']);
    expect(get(r, 'b').attemptHistory.map((a) => a.assistance)).toEqual(['unknown', 'independent']);
    expect(get(r, 'c').attemptHistory[0]!.assistance).toBe('assisted');
    expect(get(r, 'a').attemptHistory[1]!.evaluations[0]).toMatchObject({ assistance: 'assisted', hintsUsed: 2 });
    expect(r.overview).toMatchObject({ independentAttempts: 2, assistedAttempts: 2, unknownAssistanceAttempts: 1, totalAttempts: 5 });
  });

  it('keeps history for questions no longer in the bank, separately from coverage', () => {
    const records = rec({
      interviews: [iv('i1', 'old', 1), iv('i2', 'a', 2)], submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 2)],
      evaluations: [ev('e1', 's1', 'i1', 2, 90), ev('e2', 's2', 'i2', 3, 60)],
      questions: [...bank, { id: 'old', title: 'Retired Question', category: 'Legacy', difficulty: 'hard' }],
    });
    const r = computeProgress(records, bank);
    expect(r.retired).toHaveLength(1);
    expect(r.retired[0]).toMatchObject({ id: 'old', title: 'Retired Question', inBank: false, status: 'completed', latestScore: 90 });
    expect(r.questions.map((q) => q.id)).toEqual(['a', 'b', 'c']);
    expect(r.overview).toMatchObject({ totalQuestions: 3, completedQuestions: 1, totalAttempts: 2, attemptsOnRetiredQuestions: 1, retiredQuestions: 1, totalEvaluations: 2, avgLatestScore: 60 });
    expect(r.trend.map((t) => t.evaluationId)).toEqual(['e1', 'e2']);
  });

  it('reflects question bank expansion without touching existing progress', () => {
    const records = rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 2, 70)] });
    const before = computeProgress(records, bank);
    const added: Omit<Question, 'problem'> = { id: 'd', title: 'Delta', category: 'Architecture', difficulty: 'hard', tracks: ['big-tech'] };
    const after = computeProgress(records, [...bank, added]);
    expect(after.overview).toMatchObject({ totalQuestions: 4, completedQuestions: 1, unattemptedQuestions: 3, remainingQuestions: 3, completionPct: 25 });
    expect(get(after, 'd')).toMatchObject({ status: 'unattempted', attempts: 0, latestScore: null });
    expect(get(after, 'a')).toEqual(get(before, 'a'));
    expect(after.breakdowns.category.map((g) => g.key)).toContain('Architecture');
  });

  it('breaks results down by difficulty, category and track', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'b', 2), iv('i3', 'c', 3, { submissionCount: 0 })],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 2)],
      evaluations: [ev('e1', 's1', 'i1', 2, 60), ev('e2', 's2', 'i2', 3, 80)],
    }), bank);
    const by = (rows: { key: string }[], key: string) => rows.find((x) => x.key === key)!;
    expect(r.breakdowns.difficulty.map((g) => g.key)).toEqual(['easy', 'medium', 'hard']);
    expect(by(r.breakdowns.difficulty, 'hard')).toMatchObject({ total: 1, attempted: 1, completed: 0, avgLatestScore: null });
    expect(by(r.breakdowns.category, 'Infra')).toMatchObject({ total: 2, attempted: 2, completed: 2, avgLatestScore: 70, scoredQuestions: 2 });
    expect(by(r.breakdowns.track, 'big-tech')).toMatchObject({ total: 2, completed: 2, avgLatestScore: 70 });
    expect(by(r.breakdowns.track, 'india')).toMatchObject({ total: 1, avgLatestScore: 80 }); // Beta counts in each of its tracks
    expect(by(r.breakdowns.track, 'hft')).toMatchObject({ total: 0, avgLatestScore: null });
  });

  it('maps dimension scores onto the rubric and respects N/A', () => {
    const dims = [{ id: 'requirements', score: 8, applicable: true }, { id: 'security', score: null, applicable: false }, { id: 'bogus', score: 1, applicable: true }];
    const r = computeProgress(rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 2, 70, { dimensions: dims })] }), bank);
    const d = get(r, 'a').attemptHistory[0]!.evaluations[0]!.dimensions;
    expect(d.map((x) => x.id)).toEqual(['requirements', 'security']);
    expect(d[0]).toMatchObject({ name: 'Requirements', max: 10, score: 8, applicable: true });
    expect(d[1]).toMatchObject({ score: null, applicable: false });
  });
});

// ---- assistance-aware metrics, score validity, legacy assistance, timestamp semantics ---------------

const assisted = (id: string, interviewId: string, d: number) => sub(id, interviewId, d, { assistance: 'assisted', hintsUsed: 2 });
const legacy = (id: string, interviewId: string, d: number) => sub(id, interviewId, d, { assistance: null, hintsUsed: null });

describe('independent-only performance metrics', () => {
  // a: independent 50, assisted 90, independent 60, assisted 40
  const mixed = () => rec({
    interviews: [iv('i1', 'a', 1), iv('i2', 'a', 3, { assistedInteractions: 2 }), iv('i3', 'a', 5), iv('i4', 'a', 7, { assistedInteractions: 1 })],
    submissions: [sub('s1', 'i1', 1), assisted('s2', 'i2', 3), sub('s3', 'i3', 5), assisted('s4', 'i4', 7)],
    evaluations: [ev('e1', 's1', 'i1', 2, 50), ev('e2', 's2', 'i2', 4, 90), ev('e3', 's3', 'i3', 6, 60), ev('e4', 's4', 'i4', 8, 40)],
  });

  it('computes improvement from independent attempts only, while keeping overall history and labelling it', () => {
    const a = get(computeProgress(mixed(), bank), 'a');
    expect(a).toMatchObject({
      independentImprovement: 10, independentComparableAttempts: 2, independentLatestScore: 60, independentBasisRubric: 'staff.v1',
      improvement: -10, latestScore: 40, latestAssistance: 'assisted', bestScore: 90,
    });
    // Assisted scores stay visible in the attempt history.
    expect(a.attemptHistory.map((x) => [x.assistance, x.score])).toEqual([['independent', 50], ['assisted', 90], ['independent', 60], ['assisted', 40]]);
  });

  it('is unavailable (not zero) until two independent attempts have comparable scores', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 3, { assistedInteractions: 1 })],
      submissions: [sub('s1', 'i1', 1), assisted('s2', 'i2', 3)],
      evaluations: [ev('e1', 's1', 'i1', 2, 50), ev('e2', 's2', 'i2', 4, 80)],
    }), bank);
    expect(get(r, 'a')).toMatchObject({ independentImprovement: null, independentComparableAttempts: 1, independentLatestScore: 50, improvement: 30 });
  });

  it('keeps positive, zero and negative independent improvement', () => {
    const pair = (q: string, n: number, s1: number, s2: number) => ({
      interviews: [iv(`${q}1`, q, n), iv(`${q}2`, q, n + 1)], submissions: [sub(`${q}s1`, `${q}1`, n), sub(`${q}s2`, `${q}2`, n + 1)],
      evaluations: [ev(`${q}e1`, `${q}s1`, `${q}1`, n, s1), ev(`${q}e2`, `${q}s2`, `${q}2`, n + 1, s2)],
    });
    const parts = [pair('a', 1, 50, 65), pair('b', 3, 70, 70), pair('c', 5, 80, 70)];
    const r = computeProgress(rec({ interviews: parts.flatMap((x) => x.interviews), submissions: parts.flatMap((x) => x.submissions), evaluations: parts.flatMap((x) => x.evaluations) }), bank);
    expect(get(r, 'a').independentImprovement).toBe(15);
    expect(get(r, 'b').independentImprovement).toBe(0); // zero is a real value, not "unavailable"
    expect(get(r, 'c').independentImprovement).toBe(-10);
  });

  it('never lets unknown-assistance attempts contribute, yet keeps their scores visible', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 3), iv('i3', 'a', 5)],
      submissions: [sub('s1', 'i1', 1), legacy('s2', 'i2', 3), sub('s3', 'i3', 5)],
      evaluations: [ev('e1', 's1', 'i1', 2, 50), ev('e2', 's2', 'i2', 4, 80), ev('e3', 's3', 'i3', 6, 70)],
    }), bank);
    const a = get(r, 'a');
    expect(a).toMatchObject({ independentImprovement: 20, independentComparableAttempts: 2, improvement: 20 });
    expect(a.attemptHistory[1]).toMatchObject({ assistance: 'unknown', score: 80 });
    const only = computeProgress(rec({ interviews: [iv('i1', 'b', 1), iv('i2', 'b', 2)], submissions: [legacy('s1', 'i1', 1), legacy('s2', 'i2', 2)], evaluations: [ev('e1', 's1', 'i1', 1, 40), ev('e2', 's2', 'i2', 2, 90)] }), bank);
    expect(get(only, 'b')).toMatchObject({ independentImprovement: null, independentLatestScore: null, independentComparableAttempts: 0, improvement: 50 });
    expect(only.overview).toMatchObject({ independentAvgLatestScore: null, independentScoredQuestions: 0, avgLatestScore: 90, unknownAssistanceAttempts: 2 });
  });

  it('applies rubric compatibility within the independent history, with its own basis', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 3), iv('i3', 'a', 5), iv('i4', 'a', 7, { assistedInteractions: 1 })],
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 3), sub('s3', 'i3', 5), assisted('s4', 'i4', 7)],
      evaluations: [
        ev('e1', 's1', 'i1', 2, 40, { rubricVersion: 'staff.v0' }), ev('e2', 's2', 'i2', 4, 60), ev('e3', 's3', 'i3', 6, 75),
        ev('e4', 's4', 'i4', 8, 90, { rubricVersion: 'staff.v0' }), // latest overall, on another rubric
      ],
    }), bank);
    expect(get(r, 'a')).toMatchObject({ independentImprovement: 15, independentComparableAttempts: 2, independentLatestScore: 75, independentBasisRubric: 'staff.v1', basisRubric: 'staff.v0' });
  });

  it('averages the latest independent evaluation per question, beside the overall average', () => {
    const r = computeProgress(rec({
      interviews: [iv('a1', 'a', 1), iv('a2', 'a', 3), iv('a3', 'a', 5, { assistedInteractions: 1 }), iv('b1', 'b', 2), iv('c1', 'c', 4, { assistedInteractions: 1 })],
      submissions: [sub('as1', 'a1', 1), sub('as2', 'a2', 3), assisted('as3', 'a3', 5), sub('bs1', 'b1', 2), assisted('cs1', 'c1', 4)],
      evaluations: [
        ev('ae1', 'as1', 'a1', 2, 40), ev('ae2', 'as2', 'a2', 4, 60), ev('ae3', 'as3', 'a3', 6, 95), // a: independent 40 then 60; assisted 95 afterwards
        ev('be1', 'bs1', 'b1', 3, 80, { rubricVersion: 'staff.v0' }), // b: independent but on another rubric
        ev('ce1', 'cs1', 'c1', 5, 70), // c: assisted only
      ],
    }), bank);
    expect(get(r, 'a')).toMatchObject({ latestScore: 95, latestAssistance: 'assisted', independentLatestScore: 60 }); // the assisted score does not hide the independent one
    expect(r.overview).toMatchObject({ independentAvgLatestScore: 60, independentScoredQuestions: 1, avgLatestScore: 82.5, scoredQuestions: 2, excludedFromAverage: 1 });
  });

  it('reports no independent average when there is no independent evaluation', () => {
    const r = computeProgress(rec(), bank);
    expect(r.overview).toMatchObject({ independentAvgLatestScore: null, independentScoredQuestions: 0 });
  });
});

describe('invalid evaluation scores', () => {
  const one = (score: number | null) => computeProgress(rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 2, score)] }), bank);

  it.each([[0], [100], [0.1], [99.9], [72.5]])('accepts the valid score %s (zero and 100 included)', (score) => {
    const r = one(score);
    expect(get(r, 'a')).toMatchObject({ status: 'completed', latestScore: score, bestScore: score, evaluations: 1, invalidEvaluations: 0 });
    expect(r.overview).toMatchObject({ completedQuestions: 1, avgLatestScore: score, invalidEvaluations: 0 });
    expect(r.trend).toHaveLength(1);
  });

  it.each([
    [null, 'missing', null], [Number.NaN, 'non-finite', null], [Infinity, 'non-finite', null], [-Infinity, 'non-finite', null],
    [-0.1, 'out-of-range', -0.1], [100.5, 'out-of-range', 100.5], [150, 'out-of-range', 150],
  ])('excludes the invalid score %s from every figure but keeps it identifiable', (score, reason, raw) => {
    const r = one(score as number | null);
    expect(get(r, 'a')).toMatchObject({ status: 'attempted', evaluations: 0, invalidEvaluations: 1, latestScore: null, bestScore: null, improvement: null, independentLatestScore: null });
    expect(r.overview).toMatchObject({ completedQuestions: 0, remainingQuestions: 3, avgLatestScore: null, independentAvgLatestScore: null, totalEvaluations: 0, invalidEvaluations: 1 });
    expect(r.trend).toEqual([]);
    expect(get(r, 'a').attemptHistory[0]!.evaluations).toEqual([expect.objectContaining({ id: 'e1', valid: false, invalidReason: reason, rawScore: raw, score: null, comparable: false })]);
  });

  it('keeps an earlier successful evaluation when a later one is invalid', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 5)], submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 5)],
      evaluations: [ev('e1', 's1', 'i1', 2, 70), ev('e2', 's2', 'i2', 6, 150)],
    }), bank);
    expect(get(r, 'a')).toMatchObject({
      status: 'completed', attempts: 2, evaluations: 1, invalidEvaluations: 1, latestScore: 70, bestScore: 70,
      improvement: null, independentImprovement: null, independentLatestScore: 70,
    });
    expect(r.overview).toMatchObject({ completedQuestions: 1, avgLatestScore: 70, independentAvgLatestScore: 70, totalEvaluations: 1, invalidEvaluations: 1 });
    expect(r.trend.map((t) => t.evaluationId)).toEqual(['e1']);
    expect(get(r, 'a').attemptHistory[1]!.evaluations[0]).toMatchObject({ id: 'e2', valid: false, invalidReason: 'out-of-range', rawScore: 150 });
  });

  it('lets a valid evaluation follow an invalid one and complete the question', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1), sub('s2', 'i1', 3)],
      evaluations: [ev('e1', 's1', 'i1', 2, null), ev('e2', 's2', 'i1', 4, 0)],
    }), bank);
    expect(get(r, 'a')).toMatchObject({ status: 'completed', evaluations: 1, invalidEvaluations: 1, latestScore: 0, bestScore: 0 });
  });
});

describe('legacy assistance classification', () => {
  const cls = (r: ReturnType<typeof computeProgress>, q: string) => get(r, q).attemptHistory.map((a) => a.assistance);

  it('derives drawing-only attempts from what the data can establish', () => {
    const r = computeProgress(rec({
      interviews: [
        iv('old1', 'b', 2, { submissionCount: 0 }), // before any recorded snapshot, no trainer evidence
        iv('old2', 'b', 3, { submissionCount: 0, assistedInteractions: 1 }), // trainer use is recorded, so known
        iv('first', 'a', 9), // carries the first snapshot (independent)
        iv('new1', 'c', 12, { submissionCount: 0 }), // created once tracking was active, no trainer rows
        iv('new2', 'c', 13, { submissionCount: 0, assistedInteractions: 3 }),
      ],
      submissions: [sub('s1', 'first', 10)],
      evaluations: [],
    }), bank);
    expect(cls(r, 'b')).toEqual(['unknown', 'assisted']);
    expect(cls(r, 'a')).toEqual(['independent']);
    expect(cls(r, 'c')).toEqual(['independent', 'assisted']);
    expect(r.overview).toMatchObject({ independentAttempts: 2, assistedAttempts: 2, unknownAssistanceAttempts: 1 });
  });

  it('treats every drawing-only attempt as unknown when assistance tracking has never been recorded', () => {
    const none = computeProgress(rec({ interviews: [iv('i1', 'a', 1, { submissionCount: 0 }), iv('i2', 'b', 2, { submissionCount: 1 })], submissions: [legacy('s1', 'i2', 2)] }), bank);
    expect(cls(none, 'a')).toEqual(['unknown']);
    expect(cls(none, 'b')).toEqual(['unknown']);
    expect(none.overview.independentAttempts).toBe(0);
  });

  it('does not let unknown drawing-only attempts into independent metrics', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1, { submissionCount: 0 }), iv('i2', 'a', 5)], submissions: [sub('s1', 'i2', 5)], evaluations: [ev('e1', 's1', 'i2', 6, 70)],
    }), bank);
    expect(cls(r, 'a')).toEqual(['unknown', 'independent']);
    expect(get(r, 'a')).toMatchObject({ independentComparableAttempts: 1, independentImprovement: null });
  });
});

describe('timestamp semantics', () => {
  it('orders attempts by session creation, so later saves never reorder history or score progression', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1, { updatedAt: day(25) }), iv('i2', 'a', 5)], // the older session was saved again much later
      submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 5)],
      evaluations: [ev('e1', 's1', 'i1', 2, 50), ev('e2', 's2', 'i2', 6, 70)],
    }), bank);
    const a = get(r, 'a');
    expect(a.attemptHistory.map((x) => [x.number, x.id, x.startedAt])).toEqual([[1, 'i1', day(1)], [2, 'i2', day(5)]]);
    expect(a).toMatchObject({ improvement: 20, independentImprovement: 20, latestScore: 70 });
  });

  it('selects the latest evaluation by completion time, falling back to creation time', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'a', 5)], submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 5)],
      evaluations: [ev('e1', 's1', 'i1', 2, 50, { completedAt: day(20) }), ev('e2', 's2', 'i2', 6, 70)],
    }), bank);
    expect(get(r, 'a').latestScore).toBe(50); // e1 completed later than e2, even though its attempt is older
    const fallback = computeProgress(rec({ interviews: [iv('i1', 'a', 1)], submissions: [sub('s1', 'i1', 1)], evaluations: [ev('e1', 's1', 'i1', 4, 60, { completedAt: null })] }), bank);
    expect(get(fallback, 'a').attemptHistory[0]!.evaluations[0]!.at).toBe(day(4));
  });

  it('orders the trend by evaluation completion time', () => {
    const r = computeProgress(rec({
      interviews: [iv('i1', 'a', 1), iv('i2', 'b', 2)], submissions: [sub('s1', 'i1', 1), sub('s2', 'i2', 2)],
      evaluations: [ev('e1', 's1', 'i1', 9, 50), ev('e2', 's2', 'i2', 4, 70)],
    }), bank);
    expect(r.trend.map((t) => t.evaluationId)).toEqual(['e2', 'e1']);
  });
});
