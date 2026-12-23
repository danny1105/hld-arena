// Pure helpers for the question selector (kept apart from React so they can be tested).
export interface BankQuestion { id: string; title: string; category: string; difficulty: 'easy' | 'medium' | 'hard' | string; tracks: string[] }
export interface PickerFilter { search: string; track: string; difficulty: string; category: string }
export const NO_PICKER_FILTER: PickerFilter = { search: '', track: 'all', difficulty: 'all', category: 'all' };

const DIFF_ORDER: Record<string, number> = { easy: 0, medium: 1, hard: 2 };
export const DIFF_LABEL: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/** Case-insensitive match on title or category; every whitespace-separated term must match. Bank order is kept. */
export function filterQuestions(list: readonly BankQuestion[], f: PickerFilter): BankQuestion[] {
  const terms = f.search.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((q) => {
    if (f.track !== 'all' && !q.tracks.includes(f.track)) return false;
    if (f.difficulty !== 'all' && q.difficulty !== f.difficulty) return false;
    if (f.category !== 'all' && q.category !== f.category) return false;
    const hay = `${q.title} ${q.category}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export const categoriesOf = (list: readonly BankQuestion[]): string[] => [...new Set(list.map((q) => q.category))].sort();
export const difficultiesOf = (list: readonly BankQuestion[]): string[] =>
  [...new Set(list.map((q) => q.difficulty))].sort((a, b) => (DIFF_ORDER[a] ?? 9) - (DIFF_ORDER[b] ?? 9));
