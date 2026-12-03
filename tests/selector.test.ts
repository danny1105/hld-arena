import { describe, expect, it } from 'vitest';
import { questions } from '../content/questions';
import { createSelector, type Rng } from '../src/server/selector';

const seeded = (seed: number): Rng => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

describe('selector', () => {
  it('is deterministic for a seeded rng and varies by seed', () => {
    const run = (s: number) => { const x = createSelector(questions, seeded(s)); return questions.map(() => x.next().id); };
    expect(run(1)).toEqual(run(1));
    expect(run(1)).not.toEqual(run(2));
  });
  it('does not repeat until exhausted', () => {
    const x = createSelector(questions, seeded(7));
    const ids = questions.map(() => x.next().id);
    expect(new Set(ids).size).toBe(questions.length);
  });
  it('resets after exhaustion without immediate repeat', () => {
    const x = createSelector(questions, seeded(3));
    let last = '';
    for (let i = 0; i < questions.length; i++) last = x.next().id;
    expect(x.next().id).not.toBe(last);
  });
  it('handles single-item pool and rejects empty', () => {
    const one = createSelector([questions[0]!], () => 0.5);
    expect(one.next().id).toBe(one.next().id);
    expect(() => createSelector([])).toThrow();
  });
});
