import { describe, expect, it } from 'vitest';
import { CATEGORIES, computeScore, verdictFor } from '../src/review/rubric';
import { reportJsonSchema, validateReport, ReportError } from '../src/review/schema';
import { validReport } from './fixtures';

describe('rubric scoring', () => {
  it('rubric totals 100', () => expect(CATEGORIES.reduce((n, c) => n + c.max, 0)).toBe(100));

  it('normalises over applicable categories only', () => {
    const all = CATEGORIES.map((c) => ({ id: c.id, applicable: true, score: c.max }));
    expect(computeScore(all).score).toBe(100);
    // security + observability (10 pts) not applicable; rest at 50% -> 50
    const half = CATEGORIES.map((c) => (c.id === 'security' || c.id === 'observability'
      ? { id: c.id, applicable: false, score: null } : { id: c.id, applicable: true, score: c.max / 2 }));
    expect(computeScore(half).score).toBe(50);
  });

  it('rejects out-of-range scores instead of clamping', () => {
    const base = CATEGORIES.map((c) => ({ id: c.id, applicable: true, score: 1 }));
    expect(() => computeScore(base.map((c) => (c.id === 'security' ? { ...c, score: 6 } : c)))).toThrow(/security/);
    expect(() => computeScore(base.map((c) => (c.id === 'security' ? { ...c, score: -1 } : c)))).toThrow();
    expect(() => computeScore(base.slice(1))).toThrow(/missing/);
    expect(() => computeScore(base.map((c) => ({ ...c, applicable: false, score: null })))).toThrow(/no applicable/);
  });

  it.each([[100, 'Strong Hire'], [90, 'Strong Hire'], [89.9, 'Hire'], [80, 'Hire'], [79.9, 'Lean Hire'], [70, 'Lean Hire'],
    [69.9, 'Borderline'], [60, 'Borderline'], [59.9, 'Lean No Hire'], [45, 'Lean No Hire'], [44.9, 'No Hire'], [0, 'No Hire']])(
    'verdict for %s is %s', (score, verdict) => expect(verdictFor(score)).toBe(verdict));
});

describe('report validation', () => {
  it('accepts a valid report and computes score/verdict itself, ignoring AI-supplied totals', () => {
    const v = validateReport(validReport({ overallScore: 100, verdict: 'Strong Hire' }));
    expect(v.score).toBeCloseTo(80, 0);
    expect(v.verdict).toBe('Hire');
  });
  it('rejects invalid category scores', () => {
    expect(() => validateReport(validReport({}, { security: 9 }))).toThrow(ReportError);
  });
  it('requires N/A categories to have null score and an explanation', () => {
    expect(validateReport(validReport({}, { security: null })).score).toBeGreaterThan(0);
    const r = validReport({}, { security: null }) as any;
    r.categoryScores.find((c: any) => c.id === 'security').score = 3;
    expect(() => validateReport(r)).toThrow(/not-applicable/);
    const r2 = validReport({}, { security: null }) as any;
    r2.categoryScores.find((c: any) => c.id === 'security').explanation = '';
    expect(() => validateReport(r2)).toThrow(/explanation/);
  });
  it('rejects missing/duplicate categories, wrong follow-up count and wrong schema version', () => {
    const r = validReport() as any;
    expect(() => validateReport({ ...r, categoryScores: r.categoryScores.slice(1) })).toThrow(ReportError);
    expect(() => validateReport({ ...r, categoryScores: [...r.categoryScores.slice(1), r.categoryScores[1]] })).toThrow(ReportError);
    expect(() => validateReport({ ...r, followUpQuestions: ['a', 'b'] })).toThrow(/followUpQuestions/);
    expect(() => validateReport({ ...r, schemaVersion: 'review.v0' })).toThrow(ReportError);
    expect(() => validateReport('nope')).toThrow(ReportError);
  });
  it('produces a JSON schema for the CLI', () => {
    const s = reportJsonSchema() as { type: string; properties: Record<string, unknown> };
    expect(s.type).toBe('object');
    expect(Object.keys(s.properties)).toContain('categoryScores');
  });
});
