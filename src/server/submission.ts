import { createHash } from 'node:crypto';
import { candidateElements, canonicalDrawing, extractContext, liveElements, type RawElement } from '../shared/extract.js';
import type { Db } from './db.js';

export const sha256 = (d: string | Uint8Array) => createHash('sha256').update(d).digest('hex');

export class SubmitError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

export interface SubmitResult { id: string; contentHash: string; createdAt: string; duplicate: boolean; files?: Record<string, string> }

/**
 * Creates an immutable submission from the client's official exports.
 * The hash covers question + live drawing content + embedded file ids, so an
 * identical drawing for the same interview is never submitted twice.
 * `elapsedMs` is the interview duration the client froze at click time (excludes review time).
 */
export function submit(db: Db, interviewId: string, pngBase64: string, excalidrawJson: string, id: string, now: string, elapsedMs?: number, assistance?: unknown): SubmitResult {
  const iv = db.getInterview(interviewId);
  if (!iv) throw new SubmitError(404, 'interview not found');
  const q = db.getQuestion(iv.questionId);
  if (!q) throw new SubmitError(500, 'question missing');

  let doc: { elements?: RawElement[]; files?: Record<string, unknown> };
  try { doc = JSON.parse(excalidrawJson); } catch { throw new SubmitError(400, 'design.excalidraw is not valid JSON'); }
  if (!Array.isArray(doc.elements)) throw new SubmitError(400, 'design.excalidraw has no elements');
  // The Arena-provided problem statement alone is not a design: it cannot be submitted (or qualify as an attempt).
  if (candidateElements(doc.elements).length === 0) throw new SubmitError(400, 'Nothing to submit: the canvas is empty');
  const png = Buffer.from(pngBase64, 'base64');
  if (png.length < 8 || png.subarray(1, 4).toString('latin1') !== 'PNG') throw new SubmitError(400, 'design.png is not a PNG');

  const hash = sha256(`${q.id}\n${canonicalDrawing(doc.elements, doc.files ?? {}, sha256)}`);
  const dup = db.findSubmission(interviewId, hash);
  if (dup) return { id: dup.id, contentHash: hash, createdAt: dup.createdAt, duplicate: true };

  const context = JSON.stringify(extractContext(doc.elements, { id: q.id, title: q.title }), null, 2);
  const metadata = JSON.stringify({
    submissionId: id, interviewId, createdAt: now, contentHash: hash,
    question: q, ...(iv.problemStatement ? { problemStatement: iv.problemStatement } : {}), elapsedMs: elapsedMs ?? iv.elapsedMs, assistance: assistance ?? null, elementCount: liveElements(doc.elements).length,
    files: { 'design.png': sha256(png), 'design.excalidraw': sha256(excalidrawJson), 'context.json': sha256(context) },
  }, null, 2);

  db.insertSubmission({ id, interviewId, contentHash: hash, createdAt: now, png, excalidraw: excalidrawJson, context, metadata });
  return { id, contentHash: hash, createdAt: now, duplicate: false };
}
