import { mkdtempSync, chmodSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CATEGORIES } from '../src/review/rubric';

export function pngBytes(w = 64, h = 48): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}

export const el = (id: string, extra: object = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1, ...extra });
export const doc = (elements: object[]) => JSON.stringify({ type: 'excalidraw', version: 2, elements, files: {} });

export function validReport(over: Record<string, unknown> = {}, scores: Record<string, number | null> = {}) {
  const cats = CATEGORIES.map((c) => {
    const s = c.id in scores ? scores[c.id]! : Math.round(c.max * 0.8);
    return { id: c.id, applicable: s !== null, score: s, explanation: `why ${c.id}`, evidence: ['API Gateway'], missingConsiderations: [], improvements: [] };
  });
  return {
    schemaVersion: 'review.v1',
    executiveSummary: {
      overallAssessment: 'Reasonable design', keyStrengths: ['clear flow'], keyWeaknesses: ['no caching'], designMaturity: 'senior',
      staffReadiness: { assessment: 'approaching', rationale: 'needs depth' },
    },
    architectureUnderstanding: {
      summary: 'A service with a DB', components: [{ name: 'API', responsibility: 'serve' }], flows: [{ name: 'read', description: 'client -> API' }],
      decisions: [{ decision: 'SQL store', basis: 'explicit' }], ambiguities: [],
    },
    categoryScores: cats,
    findings: [{ title: 'Single DB', severity: 'high', classification: 'missing_consideration', affectedComponents: ['DB'], evidence: ['DB'], explanation: 'x', productionImpact: 'y', remediation: 'z', tradeoffs: 't' }],
    failureScenarios: [{ trigger: 'DB down', expectedBehavior: 'errors', recoveryPresent: [], recoveryMissing: ['failover'], dataRisks: 'none', improvements: ['replica'] }],
    followUpQuestions: ['q1', 'q2', 'q3', 'q4', 'q5'],
    improvements: { critical: ['add replica'], highImpact: [], optional: [], alternatives: [{ approach: 'a', tradeoffs: 'b' }] },
    learningRecommendations: [{ concept: 'replication', why: 'availability' }],
    ...over,
  };
}

const dirs: string[] = [];
export const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'arena-')); dirs.push(d); return d; };
export function cleanupDirs() {
  while (dirs.length) {
    const d = dirs.pop()!;
    const subs = join(d, 'submissions');
    if (existsSync(subs)) for (const s of readdirSync(subs)) chmodSync(join(subs, s), 0o755); // mirrored dirs are read-only
    rmSync(d, { recursive: true, force: true });
  }
}

/** Creates an interview with a drawing and returns its submission id. */
export async function makeSubmission(app: FastifyInstance, elements: object[] = [el('a'), el('b')], png: Buffer = pngBytes()) {
  const iv = (await app.inject({ method: 'POST', url: '/api/interviews' })).json() as { id: string };
  await app.inject({ method: 'PUT', url: `/api/interviews/${iv.id}`, payload: { elements, appState: {}, files: {}, elapsedMs: 600000 } });
  const r = await app.inject({ method: 'POST', url: `/api/interviews/${iv.id}/submit`, payload: { png: png.toString('base64'), excalidraw: doc(elements) } });
  return { interviewId: iv.id, ...(r.json() as { id: string; contentHash: string; duplicate: boolean }) };
}

/** A valid trainer response for the given request (hint/deeper/direction). */
export function validTrainer(action: 'hint' | 'deeper' | 'direction' = 'hint', depth = 1, topic = 'Idempotency', over: Record<string, unknown> = {}) {
  const text = 'What happens to a payment if the client retries the same request after a timeout, and how would your design recognise that the second request is a duplicate of the first one?';
  return {
    schemaVersion: 'trainer.v1', type: action, topic, depth: action === 'direction' ? 0 : depth,
    title: action === 'direction' ? 'Direction check' : `${topic} (level ${depth})`, text, explanation: null,
    componentRefs: ['API Gateway'], topicAddressed: false, deeperAvailable: action !== 'direction' && depth < 3,
    direction: action === 'direction' ? { assessment: 'reasonable', positive: 'Clear separation of the entry point.', nextConsideration: 'Think about how retries interact with your write path.' } : null,
    ...over,
  };
}

/** What the model actually emits now: content only (no type/depth/version/deeperAvailable). */
export function slimTrainer(action: 'hint' | 'deeper' | 'direction' = 'hint', topic = 'Idempotency', over: Record<string, unknown> = {}) {
  return {
    topic, title: action === 'direction' ? 'Direction check' : `About ${topic}`,
    text: 'What happens to a payment if the client retries the same request after a timeout, and how would your design recognise that the second request is a duplicate of the first one?',
    topicAddressed: false, componentRefs: ['API Gateway'],
    ...(action === 'direction' ? { direction: { assessment: 'reasonable', positive: 'Clear separation of the entry point.', nextConsideration: 'Think about how retries interact with your write path.' } } : {}),
    ...over,
  };
}
