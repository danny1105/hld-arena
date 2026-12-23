// Pure extraction of structured context from Excalidraw elements.
// Only explicit data is reported: text, shapes, arrow bindings and labels.
// No relationship is inferred from proximity, overlap or naming.

export interface RawElement {
  id: string;
  type: string;
  isDeleted?: boolean;
  x?: number; y?: number; width?: number; height?: number;
  text?: string;
  containerId?: string | null;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  [k: string]: unknown;
}

export interface QuestionInfo { id: string; title: string }
export interface Endpoint { id: string; label: string | null }
export interface Relationship {
  arrowId: string;
  from: Endpoint;
  to: Endpoint;
  directed: boolean;      // at least one arrowhead is drawn
  bidirectional: boolean; // arrowheads on both ends
  label: string | null;
}
export interface Context {
  schemaVersion: 1;
  question: QuestionInfo;
  counts: Record<string, number>;
  components: { id: string; type: string; label: string | null; x: number; y: number; width: number; height: number }[];
  texts: { id: string; text: string; x: number; y: number }[];
  arrows: { id: string; label: string | null; fromId: string | null; toId: string | null; startArrowhead: string | null; endArrowhead: string | null }[];
  relationships: Relationship[];
}

const NON_COMPONENT = new Set(['text', 'arrow', 'line', 'freedraw', 'selection']);

export const liveElements = (els: readonly RawElement[]): RawElement[] => els.filter((e) => !e.isDeleted);

/** Content Arena placed on the canvas itself (the problem statement). Identified by `customData`, never by text or position. */
export const isArenaGenerated = (e: RawElement): boolean =>
  !!e.customData && typeof e.customData === 'object' && (e.customData as { source?: unknown }).source === 'arena';

/** Live elements the candidate authored: everything except Arena-generated content. */
export const candidateElements = (els: readonly RawElement[]): RawElement[] => liveElements(els).filter((e) => !isArenaGenerated(e));

export function extractContext(all: readonly RawElement[], question: QuestionInfo): Context {
  // Candidate work only: the Arena problem statement is supplied separately and must not read as the candidate's own text.
  const els = candidateElements(all);
  const byId = new Map(els.map((e) => [e.id, e]));

  // Bound labels: text elements whose containerId points at a live element.
  const labels = new Map<string, string[]>();
  for (const e of els) {
    if (e.type === 'text' && e.containerId && byId.has(e.containerId)) {
      const list = labels.get(e.containerId) ?? [];
      list.push(e.text ?? '');
      labels.set(e.containerId, list);
    }
  }
  const labelOf = (id: string): string | null => {
    const l = labels.get(id)?.join('\n').trim();
    return l ? l : null;
  };
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);

  const counts: Record<string, number> = {};
  for (const e of els) counts[e.type] = (counts[e.type] ?? 0) + 1;

  const components = els
    .filter((e) => !NON_COMPONENT.has(e.type))
    .map((e) => ({ id: e.id, type: e.type, label: labelOf(e.id), x: num(e.x), y: num(e.y), width: num(e.width), height: num(e.height) }));

  const texts = els
    .filter((e) => e.type === 'text' && !(e.containerId && byId.has(e.containerId)))
    .map((e) => ({ id: e.id, text: e.text ?? '', x: num(e.x), y: num(e.y) }));

  // An arrow end counts only if it is explicitly bound to a live, non-text element.
  const target = (b: { elementId: string } | null | undefined): string | null => {
    const t = b ? byId.get(b.elementId) : undefined;
    return t && t.type !== 'text' && t.type !== 'arrow' ? t.id : null;
  };

  const arrowEls = els.filter((e) => e.type === 'arrow');
  const arrows = arrowEls.map((a) => ({
    id: a.id,
    label: labelOf(a.id),
    fromId: target(a.startBinding),
    toId: target(a.endBinding),
    startArrowhead: a.startArrowhead ?? null,
    endArrowhead: a.endArrowhead ?? null,
  }));

  const relationships: Relationship[] = [];
  for (const a of arrows) {
    if (!a.fromId || !a.toId) continue; // unbound end: no relationship is claimed
    const start = !!a.startArrowhead, end = !!a.endArrowhead;
    const reversed = start && !end; // arrowhead only at the start => points back at the start shape
    const [f, t] = reversed ? [a.toId, a.fromId] : [a.fromId, a.toId];
    relationships.push({
      arrowId: a.id,
      from: { id: f, label: labelOf(f) },
      to: { id: t, label: labelOf(t) },
      directed: start || end,
      bidirectional: start && end,
      label: a.label,
    });
  }

  return { schemaVersion: 1, question, counts, components, texts, arrows, relationships };
}

/** Recursively key-sorted JSON so equal content always serialises identically. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

const VOLATILE = new Set(['version', 'versionNonce', 'updated']);

/** Canonical drawing content used for deterministic hashing (ignores edit bookkeeping). */
export function canonicalDrawing(
  all: readonly RawElement[],
  files: Record<string, unknown>,
  digest: (s: string) => string,
): string {
  const els = liveElements(all).map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !VOLATILE.has(k))));
  // Embedded images participate by content, not just id: hash each file's dataURL/mimeType.
  const fileHashes = Object.fromEntries(Object.entries(files).map(([id, f]) => {
    const o = (f && typeof f === 'object' ? f : {}) as { dataURL?: unknown; mimeType?: unknown };
    return [id, digest(`${String(o.mimeType ?? '')}|${typeof o.dataURL === 'string' ? o.dataURL : ''}`)];
  }));
  return stableStringify({ elements: els, files: fileHashes });
}
