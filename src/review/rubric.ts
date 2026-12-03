// Versioned rubric + deterministic scoring. The AI never supplies the total or the verdict.

export const RUBRIC_VERSION = 'staff.v1';
export const REVIEWER_PROMPT_VERSION = 'reviewer.v1';
export const REVIEW_SCHEMA_VERSION = 'review.v1';
export const TARGET_LEVEL = 'Staff Software Engineer';
/** Runtime review model policy: fixed, no fallback, not configurable. */
export const REVIEW_MODEL = 'sonnet';
export const REVIEW_EFFORT = 'high';

export const CATEGORIES = [
  { id: 'requirements', name: 'Requirements', max: 10 },
  { id: 'architecture', name: 'High-level architecture', max: 15 },
  { id: 'scalability', name: 'Scalability and capacity estimation', max: 15 },
  { id: 'data', name: 'Database design and consistency', max: 15 },
  { id: 'reliability', name: 'Reliability and fault tolerance', max: 15 },
  { id: 'tradeoffs', name: 'Technical decisions and trade-offs', max: 15 },
  { id: 'security', name: 'Security', max: 5 },
  { id: 'observability', name: 'Observability and operations', max: 5 },
  { id: 'communication', name: 'Diagram and written communication', max: 5 },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]['id'];
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [CategoryId, ...CategoryId[]];
export const maxFor = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)!.max;

export const VERDICTS = ['Strong Hire', 'Hire', 'Lean Hire', 'Borderline', 'Lean No Hire', 'No Hire'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface CategoryScoreInput { id: CategoryId; applicable: boolean; score: number | null }

export class ScoreError extends Error {}

/** Rejects (never clamps) out-of-range scores; normalises applicable categories to 0-100. */
export function computeScore(cats: readonly CategoryScoreInput[]): { score: number; verdict: Verdict } {
  const seen = new Set<string>();
  let got = 0, possible = 0;
  for (const c of cats) {
    if (seen.has(c.id)) throw new ScoreError(`duplicate category ${c.id}`);
    seen.add(c.id);
    if (!c.applicable) continue;
    const max = maxFor(c.id);
    if (typeof c.score !== 'number' || !Number.isFinite(c.score) || c.score < 0 || c.score > max) {
      throw new ScoreError(`category ${c.id}: score ${String(c.score)} outside 0..${max}`);
    }
    got += c.score;
    possible += max;
  }
  for (const c of CATEGORIES) if (!seen.has(c.id)) throw new ScoreError(`missing category ${c.id}`);
  if (possible === 0) throw new ScoreError('no applicable categories');
  const score = Math.round((got / possible) * 1000) / 10;
  return { score, verdict: verdictFor(score) };
}

export function verdictFor(score: number): Verdict {
  if (score >= 90) return 'Strong Hire';
  if (score >= 80) return 'Hire';
  if (score >= 70) return 'Lean Hire';
  if (score >= 60) return 'Borderline';
  if (score >= 45) return 'Lean No Hire';
  return 'No Hire';
}
