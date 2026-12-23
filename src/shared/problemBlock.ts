// The Arena-provided problem statement drawn on the canvas of every new session, built from native Excalidraw
// element JSON. Pure and deterministic given `newId`, so layout is testable without a browser. It is generated
// once, on the server, when the session row is created and then saved like any other canvas content; it is never
// rebuilt on load, so restoring or refreshing cannot duplicate it and deleting it is respected.
import type { RawElement } from './extract.js';

export const PROBLEM_HEADING = 'PROBLEM STATEMENT — PROVIDED BY ARENA';
/** Marker on every generated element (Excalidraw keeps `customData` through save, restore and export). */
export const ARENA_CUSTOM_DATA = { source: 'arena', type: 'problem-statement' } as const;

const ORIGIN = { x: 40, y: 40 };
const WIDTH = 620;
const PAD = 24;
const GAP = 12;
const LINE = 1.25;
const FONT_FAMILY = 2; // Helvetica: a plain face with predictable metrics
// Deliberately generous average glyph widths (as a fraction of font size) so wrapped text never overflows the box.
const CHAR_W = 0.58;
const CHAR_W_CAPS = 0.66;

export const charWidth = (text: string, fontSize: number) => (text === text.toUpperCase() ? CHAR_W_CAPS : CHAR_W) * fontSize;
const maxChars = (text: string, fontSize: number) => Math.max(1, Math.floor((WIDTH - 2 * PAD) / charWidth(text, fontSize)));

/** Greedy word wrap. Words longer than a line are split so nothing can exceed `limit`. */
export function wrapText(text: string, limit: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word.length > limit) {
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(word.slice(0, limit)); word = word.slice(limit);
    }
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= limit) cur += ` ${word}`;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines;
}

const hashInt = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return Math.abs(h | 0); };

function base(id: string, type: string, groupId: string, x: number, y: number, width: number, height: number): RawElement {
  return {
    id, type, x, y, width, height, angle: 0,
    strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid',
    roughness: 0, opacity: 100, groupIds: [groupId], frameId: null, roundness: null,
    seed: hashInt(id), version: 1, versionNonce: hashInt(`${id}:n`), isDeleted: false, boundElements: null,
    updated: 1, link: null, locked: true, customData: { ...ARENA_CUSTOM_DATA },
  } as RawElement;
}

function textEl(id: string, groupId: string, y: number, lines: string[], fontSize: number, color: string): RawElement {
  const text = lines.join('\n');
  const width = Math.min(WIDTH - 2 * PAD, Math.max(...lines.map((l) => Math.ceil(l.length * charWidth(l, fontSize)))));
  const height = Math.ceil(lines.length * fontSize * LINE);
  return {
    ...base(id, 'text', groupId, ORIGIN.x + PAD, y, width, height), strokeColor: color,
    text, originalText: text, fontSize, fontFamily: FONT_FAMILY, textAlign: 'left', verticalAlign: 'top',
    containerId: null, autoResize: true, lineHeight: LINE,
  };
}

/** The grouped, locked block: container + heading + question title + curated scenario. Nothing else is added. */
export function buildProblemBlock(q: { title: string; problem: string }, newId: () => string): RawElement[] {
  const groupId = newId();
  const heading = wrapText(PROBLEM_HEADING, maxChars(PROBLEM_HEADING, 13));
  const title = wrapText(q.title, maxChars(q.title, 24));
  const body = wrapText(q.problem, maxChars(q.problem, 16));

  let y = ORIGIN.y + PAD;
  const h = textEl(newId(), groupId, y, heading, 13, '#6454d6');
  y += (h.height as number) + GAP;
  const t = textEl(newId(), groupId, y, title, 24, '#1e1e1e');
  y += (t.height as number) + GAP;
  const b = textEl(newId(), groupId, y, body, 16, '#1e1e1e');
  y += (b.height as number) + PAD;

  const box = {
    ...base(newId(), 'rectangle', groupId, ORIGIN.x, ORIGIN.y, WIDTH, y - ORIGIN.y),
    strokeColor: '#6454d6', backgroundColor: '#f3f0ff', strokeWidth: 2, roundness: { type: 3 },
  };
  return [box, h, t, b]; // container first so it renders beneath the text
}
