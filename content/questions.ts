export type Difficulty = 'easy' | 'medium' | 'hard';

/**
 * Tracks group questions by the kind of company they are typically practised for.
 * They are topical tags (a question may belong to several), not claims about any company's interviews.
 */
export const TRACKS = [
  { id: 'big-tech', label: 'Big Tech' },
  { id: 'hft', label: 'HFT / Trading' },
  { id: 'ai-labs', label: 'AI Labs' },
  { id: 'india', label: 'Indian Companies' },
] as const;
export type Track = (typeof TRACKS)[number]['id'];
export const TRACK_IDS: readonly string[] = TRACKS.map((t) => t.id);

export interface Question {
  id: string; title: string; category: string; difficulty: Difficulty;
  tracks: Track[];
  /** Optional, curated by hand: companies this question is commonly associated with. Not verified by the app. */
  companies?: string[];
}

const q = (title: string, category: string, difficulty: Difficulty, tracks: Track[], companies?: string[]): Question => ({
  id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  title, category, difficulty, tracks, ...(companies ? { companies } : {}),
});

export const questions: Question[] = [
  q('URL Shortener', 'Web Services', 'easy', ['big-tech', 'india']),
  q('Distributed Message Queue', 'Messaging', 'hard', ['big-tech', 'ai-labs']),
  q('Distributed Cache', 'Storage', 'medium', ['big-tech', 'india']),
  q('Rate Limiter', 'Infrastructure', 'medium', ['big-tech', 'ai-labs']),
  q('Distributed Job Scheduler', 'Infrastructure', 'hard', ['big-tech', 'ai-labs']),
  q('Notification System', 'Messaging', 'medium', ['big-tech', 'india']),
  q('Payment Gateway', 'Fintech', 'hard', ['big-tech', 'india']),
  q('E-commerce Ordering System', 'Fintech', 'medium', ['big-tech', 'india']),
  q('Distributed Key-Value Store', 'Storage', 'hard', ['big-tech']),
  q('Search Autocomplete', 'Search', 'medium', ['big-tech']),
  q('Chat Application', 'Realtime', 'medium', ['big-tech', 'india']),
  q('Distributed Logging', 'Observability', 'medium', ['big-tech']),
  q('Metrics Aggregation', 'Observability', 'hard', ['big-tech']),
  q('File Storage System', 'Storage', 'medium', ['big-tech']),
  q('News Feed', 'Social', 'medium', ['big-tech']),
  q('Ride-Sharing Platform', 'Realtime', 'hard', ['big-tech', 'india']),
  q('Video Streaming Platform', 'Media', 'hard', ['big-tech', 'india']),
  q('Distributed Lock Manager', 'Coordination', 'hard', ['big-tech']),
  q('Workflow Engine', 'Infrastructure', 'hard', ['big-tech', 'ai-labs']),
  q('Vector Database', 'Storage', 'hard', ['big-tech', 'ai-labs']),
  // Draft additions so every track has content; curate freely.
  q('Limit Order Book and Matching Engine', 'Trading', 'hard', ['hft']),
  q('Market Data Feed Distribution', 'Trading', 'hard', ['hft']),
  q('LLM Inference Serving Platform', 'AI Infrastructure', 'hard', ['ai-labs']),
  q('GPU Training Job Scheduler', 'AI Infrastructure', 'hard', ['ai-labs']),
  q('UPI-style Instant Payment System', 'Fintech', 'hard', ['india']),
  q('Quick-Commerce Order Dispatch', 'Commerce', 'hard', ['india']),
  // Infrastructure and distributed-systems expansion.
  q('Consistent Hashing', 'Distributed Systems', 'medium', ['big-tech', 'india']),
  q('Distributed ID Generator', 'Infrastructure', 'medium', ['big-tech', 'india']),
  q('API Gateway', 'Infrastructure', 'medium', ['big-tech', 'india']),
  q('Service Discovery', 'Infrastructure', 'medium', ['big-tech', 'ai-labs']),
  q('Distributed Configuration Store', 'Coordination', 'hard', ['big-tech', 'ai-labs']),
  q('Distributed Transaction Coordinator', 'Coordination', 'hard', ['big-tech', 'india']),
  q('Change Data Capture System', 'Data Infrastructure', 'hard', ['big-tech']),
  q('Web Crawler', 'Search', 'hard', ['big-tech', 'ai-labs']),
  q('Feature Flag Platform', 'Infrastructure', 'medium', ['big-tech']),
  q('Distributed Search Engine', 'Search', 'hard', ['big-tech']),
  q('Multi-tenant SaaS Platform', 'Architecture', 'hard', ['big-tech', 'india']),
  q('Distributed Counter', 'Distributed Systems', 'medium', ['big-tech']),
];

const DIFFS = new Set(['easy', 'medium', 'hard']);

export const isTrack = (v: unknown): v is Track => typeof v === 'string' && TRACK_IDS.includes(v);

/** Questions in any of the given tracks (all questions when `tracks` is empty or omitted). */
export const inTracks = (list: readonly Question[], tracks?: readonly string[]): Question[] =>
  !tracks || tracks.length === 0 ? [...list] : list.filter((x) => x.tracks.some((t) => tracks.includes(t)));

/** Throws on an invalid bank. */
export function validateQuestions(list: unknown): Question[] {
  if (!Array.isArray(list)) throw new Error('questions must be an array');
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (const item of list) {
    const r = item as Record<string, unknown>;
    for (const k of ['id', 'title', 'category'] as const) {
      const v = r?.[k];
      if (typeof v !== 'string' || !v.trim()) throw new Error(`question missing ${k}`);
    }
    if (typeof r.difficulty !== 'string' || !DIFFS.has(r.difficulty)) throw new Error(`bad difficulty for ${String(r.id)}`);
    if (!Array.isArray(r.tracks) || r.tracks.length === 0 || !r.tracks.every(isTrack) || new Set(r.tracks).size !== r.tracks.length) {
      throw new Error(`question ${String(r.id)} needs a non-empty list of unique, known tracks (${TRACK_IDS.join(', ')})`);
    }
    if (r.companies !== undefined && (!Array.isArray(r.companies) || !r.companies.every((c) => typeof c === 'string' && c.trim()))) {
      throw new Error(`companies for ${String(r.id)} must be a list of non-empty strings`);
    }
    if (ids.has(r.id as string)) throw new Error(`duplicate id ${String(r.id)}`);
    if (titles.has(r.title as string)) throw new Error(`duplicate title ${String(r.title)}`);
    ids.add(r.id as string);
    titles.add(r.title as string);
  }
  return list as Question[];
}
