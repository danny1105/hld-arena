import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { questions, type Question } from '../content/questions';
import { computeProgress, type ProgressRecords } from '../src/shared/progress';
import { categoriesOf, difficultiesOf, filterQuestions, NO_PICKER_FILTER } from '../src/web/practice/model';
import { QuestionPicker } from '../src/web/practice/QuestionPicker';
import { ProgressView, startLabel } from '../src/web/progress/ProgressView';

const f = (over: object) => ({ ...NO_PICKER_FILTER, ...over });
const titles = (l: { title: string }[]) => l.map((q) => q.title);

describe('question search and filtering', () => {
  it('shows the entire bank by default, attempted or not', () => {
    expect(filterQuestions(questions, NO_PICKER_FILTER)).toHaveLength(questions.length);
  });
  it('searches title and category case-insensitively, all terms required', () => {
    expect(titles(filterQuestions(questions, f({ search: 'url' })))).toEqual(['URL Shortener']);
    expect(titles(filterQuestions(questions, f({ search: '  CHAT  ' })))).toEqual(['Chat Application']);
    expect(filterQuestions(questions, f({ search: 'trading' })).every((q) => q.category === 'Trading')).toBe(true);
    expect(titles(filterQuestions(questions, f({ search: 'distributed lock' })))).toEqual(['Distributed Lock Manager']);
    expect(filterQuestions(questions, f({ search: 'zzz-nothing' }))).toEqual([]);
  });
  it('filters by track, difficulty and category, and combines them', () => {
    expect(filterQuestions(questions, f({ track: 'hft' })).every((q) => q.tracks.includes('hft'))).toBe(true);
    expect(filterQuestions(questions, f({ difficulty: 'easy' })).every((q) => q.difficulty === 'easy')).toBe(true);
    expect(titles(filterQuestions(questions, f({ category: 'Web Services' })))).toEqual(['URL Shortener']);
    expect(titles(filterQuestions(questions, f({ track: 'india', difficulty: 'easy', search: 'short' })))).toEqual(['URL Shortener']);
    expect(filterQuestions(questions, f({ track: 'hft', difficulty: 'easy' }))).toEqual([]);
  });
  it('offers category and difficulty options derived from the bank, easiest first', () => {
    expect(difficultiesOf(questions)).toEqual(['easy', 'medium', 'hard']);
    expect(categoriesOf(questions)).toContain('Web Services');
  });
});

const base = {
  questions, tracks: [{ id: 'big-tech', label: 'Big Tech', count: 10 }, { id: 'hft', label: 'HFT / Trading', count: 2 }],
  track: 'all', onTrack: () => undefined, busy: false, message: null, onStartQuestion: () => undefined, onStartRandom: () => undefined, onClose: () => undefined,
};

describe('QuestionPicker', () => {
  const html = renderToStaticMarkup(<QuestionPicker {...base} />);
  it('opens on Choose question (targeted practice) by default, with Start Practice disabled until a selection', () => {
    expect(html).toContain('role="dialog"');
    expect(html).toMatch(/aria-pressed="true">Choose question</);
    expect(html).toMatch(/aria-pressed="false">Random question</);
    expect(html).toMatch(/<button type="submit" class="btn primary" disabled="">Start Practice</);
    expect(html).not.toContain('Draw random question');
  });
  it('lists every question with title, difficulty and category, plus an All Tracks option', () => {
    expect(html).toContain('URL Shortener');
    expect(html).toContain('Web Services');
    expect(html).toContain('>Easy<');
    expect(html).toContain('All Tracks');
    expect((html.match(/role="option"/g) ?? []).length).toBe(questions.length);
    expect(html).toContain(`${questions.length} of ${questions.length}`);
  });
  it('has accessible names for the dialog, search, list and filters', () => {
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-label="Search questions"');
    expect(html).toContain('aria-label="Questions"');
    expect(html).toContain('aria-label="Filter questions"');
    expect(html).toContain('aria-label="Close question selector"');
  });
  it('disables every control while a transition is in flight and shows why a start was refused', () => {
    const busy = renderToStaticMarkup(<QuestionPicker {...base} busy message="An AI evaluation is running" />);
    expect(busy).toContain('Starting…');
    expect(busy).toContain('An AI evaluation is running');
    expect(busy).toMatch(/aria-label="Close question selector"[^>]*disabled=""|disabled=""[^>]*aria-label="Close question selector"/);
  });
});

const bank: Omit<Question, 'problem'>[] = [
  { id: 'a', title: 'Alpha', category: 'Infra', difficulty: 'easy', tracks: ['big-tech'] },
  { id: 'b', title: 'Beta', category: 'Infra', difficulty: 'medium', tracks: ['hft'] },
];
const day = (n: number) => `2026-02-0${n}T09:00:00.000Z`;
const records = (): ProgressRecords => ({
  questions: [...bank, { id: 'gone', title: 'Retired One', category: 'Old', difficulty: 'hard' }].map(({ id, title, category, difficulty }) => ({ id, title, category, difficulty })),
  interviews: [
    { id: 'i1', questionId: 'a', createdAt: day(1), updatedAt: day(1), hasDrawing: true, submissionCount: 1, assistedInteractions: 0 },
    { id: 'i2', questionId: 'gone', createdAt: day(2), updatedAt: day(2), hasDrawing: true, submissionCount: 0, assistedInteractions: 0 },
  ],
  submissions: [{ id: 's1', interviewId: 'i1', createdAt: day(1), assistance: 'independent', hintsUsed: 0 }],
  evaluations: [{ id: 'e1', submissionId: 's1', interviewId: 'i1', createdAt: day(1), completedAt: day(1), score: 70, verdict: 'Lean Hire', rubricVersion: 'staff.v1', summary: 's', dimensions: null }],
});

describe('Progress tab start action', () => {
  const report = computeProgress(records(), bank);
  it('labels unattempted questions Start and attempted or completed ones Practice again', () => {
    expect(startLabel({ status: 'unattempted' })).toBe('Start');
    expect(startLabel({ status: 'attempted' })).toBe('Practice again');
    expect(startLabel({ status: 'completed' })).toBe('Practice again');
  });
  it('adds a labelled action per active question, separate from the expand and sort buttons', () => {
    const html = renderToStaticMarkup(<ProgressView report={report} onStart={async () => undefined} />);
    expect(html).toContain('aria-label="Practice again: Alpha"');
    expect(html).toContain('aria-label="Start: Beta"');
    expect(html).toContain('aria-expanded="false"'); // history toggle is still its own control
  });
  it('never offers the action for retired questions, and not at all without a handler', () => {
    const html = renderToStaticMarkup(<ProgressView report={report} onStart={async () => undefined} />);
    expect(html).toContain('Retired One');
    expect(html).not.toContain('Retired One</button>'.replace('</button>', '') + '"');
    expect(html).not.toMatch(/aria-label="[^"]*: Retired One"/);
    expect(renderToStaticMarkup(<ProgressView report={report} />)).not.toContain('Practice again: Alpha');
  });
});
