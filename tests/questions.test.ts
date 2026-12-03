import { describe, expect, it } from 'vitest';
import { inTracks, questions, TRACKS, validateQuestions } from '../content/questions';

describe('question bank', () => {
  it('has >= 20 valid, unique questions', () => {
    expect(questions.length).toBeGreaterThanOrEqual(20);
    expect(() => validateQuestions(questions)).not.toThrow();
    expect(new Set(questions.map((x) => x.id)).size).toBe(questions.length);
    expect(new Set(questions.map((x) => x.title)).size).toBe(questions.length);
  });
  it('includes required titles', () => {
    const t = questions.map((x) => x.title);
    for (const n of ['URL Shortener', 'Vector Database', 'Distributed Lock Manager', 'Workflow Engine']) expect(t).toContain(n);
  });
  it('rejects bad data', () => {
    const ok = { id: 'a', title: 'A', category: 'c', difficulty: 'easy', tracks: ['big-tech'] };
    expect(() => validateQuestions([{ ...ok, difficulty: 'x' }])).toThrow();
    expect(() => validateQuestions([ok, ok])).toThrow();
    expect(() => validateQuestions([{ ...ok, title: '' }])).toThrow();
  });
  it('every question has known, unique tracks and every track has questions', () => {
    for (const x of questions) {
      expect(x.tracks.length).toBeGreaterThan(0);
      expect(new Set(x.tracks).size).toBe(x.tracks.length);
    }
    for (const t of TRACKS) expect(inTracks(questions, [t.id]).length).toBeGreaterThanOrEqual(2);
  });
  it('questions can belong to several tracks, and filtering is by any-of', () => {
    expect(questions.some((x) => x.tracks.length > 1)).toBe(true);
    const both = inTracks(questions, ['hft', 'ai-labs']);
    expect(both.every((x) => x.tracks.includes('hft') || x.tracks.includes('ai-labs'))).toBe(true);
    expect(both.length).toBeGreaterThan(inTracks(questions, ['hft']).length);
    expect(inTracks(questions)).toHaveLength(questions.length);
    expect(inTracks(questions, [])).toHaveLength(questions.length);
  });
  it('rejects missing, empty, unknown or duplicate tracks and bad companies', () => {
    const ok = { id: 'a', title: 'A', category: 'c', difficulty: 'easy', tracks: ['hft'] };
    expect(() => validateQuestions([ok])).not.toThrow();
    expect(() => validateQuestions([{ ...ok, tracks: undefined }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: [] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: ['faang'] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: ['hft', 'hft'] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, companies: ['Acme'] }])).not.toThrow();
    expect(() => validateQuestions([{ ...ok, companies: [''] }])).toThrow(/companies/);
  });
});
