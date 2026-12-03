import type { Question } from '../../content/questions.js';

export type Rng = () => number; // returns [0,1)

export interface Selector { next(): Question }

/**
 * Random pick without repeats until the pool is exhausted, then resets.
 * On reset the previous pick is excluded from the first draw to avoid back-to-back repeats.
 */
export function createSelector(pool: readonly Question[], rng: Rng = Math.random): Selector {
  if (pool.length === 0) throw new Error('empty question pool');
  let remaining: Question[] = [...pool];
  let last: Question | undefined;
  return {
    next() {
      if (remaining.length === 0) {
        remaining = pool.length === 1 ? [...pool] : pool.filter((p) => p !== last);
      }
      const i = Math.min(remaining.length - 1, Math.floor(rng() * remaining.length));
      const [picked] = remaining.splice(i, 1);
      last = picked!;
      return picked!;
    },
  };
}
