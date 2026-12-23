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
  it('keeps every original question id stable (saved sessions reference them)', () => {
    const original = [
      'url-shortener', 'distributed-message-queue', 'distributed-cache', 'rate-limiter', 'distributed-job-scheduler',
      'notification-system', 'payment-gateway', 'e-commerce-ordering-system', 'distributed-key-value-store',
      'search-autocomplete', 'chat-application', 'distributed-logging', 'metrics-aggregation', 'file-storage-system',
      'news-feed', 'ride-sharing-platform', 'video-streaming-platform', 'distributed-lock-manager', 'workflow-engine',
      'vector-database', 'limit-order-book-and-matching-engine', 'market-data-feed-distribution',
      'llm-inference-serving-platform', 'gpu-training-job-scheduler', 'upi-style-instant-payment-system',
      'quick-commerce-order-dispatch',
    ];
    const ids = new Set(questions.map((x) => x.id));
    for (const id of original) expect(ids.has(id)).toBe(true);
  });
  it('includes the infrastructure expansion with the intended category and difficulty', () => {
    const expected: Array<[string, string, string, string]> = [
      ['consistent-hashing', 'Consistent Hashing', 'Distributed Systems', 'medium'],
      ['distributed-id-generator', 'Distributed ID Generator', 'Infrastructure', 'medium'],
      ['api-gateway', 'API Gateway', 'Infrastructure', 'medium'],
      ['service-discovery', 'Service Discovery', 'Infrastructure', 'medium'],
      ['distributed-configuration-store', 'Distributed Configuration Store', 'Coordination', 'hard'],
      ['distributed-transaction-coordinator', 'Distributed Transaction Coordinator', 'Coordination', 'hard'],
      ['change-data-capture-system', 'Change Data Capture System', 'Data Infrastructure', 'hard'],
      ['web-crawler', 'Web Crawler', 'Search', 'hard'],
      ['feature-flag-platform', 'Feature Flag Platform', 'Infrastructure', 'medium'],
      ['distributed-search-engine', 'Distributed Search Engine', 'Search', 'hard'],
      ['multi-tenant-saas-platform', 'Multi-tenant SaaS Platform', 'Architecture', 'hard'],
      ['distributed-counter', 'Distributed Counter', 'Distributed Systems', 'medium'],
    ];
    for (const [id, title, category, difficulty] of expected) {
      expect(questions.find((x) => x.id === id)).toMatchObject({ title, category, difficulty });
    }
    expect(questions.filter((x) => x.companies).length).toBe(0); // no unverified company associations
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
    const ok = { id: 'a', title: 'A', category: 'c', difficulty: 'easy', tracks: ['hft'], problem: 'A scenario.' };
    expect(() => validateQuestions([ok])).not.toThrow();
    expect(() => validateQuestions([{ ...ok, tracks: undefined }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: [] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: ['faang'] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, tracks: ['hft', 'hft'] }])).toThrow(/tracks/);
    expect(() => validateQuestions([{ ...ok, companies: ['Acme'] }])).not.toThrow();
    expect(() => validateQuestions([{ ...ok, companies: [''] }])).toThrow(/companies/);
  });
});
