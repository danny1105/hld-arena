import { describe, expect, it } from 'vitest';
import { canonicalDrawing, extractContext, type RawElement } from '../src/shared/extract';

const box = (id: string, extra: Partial<RawElement> = {}): RawElement => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, ...extra });
const text = (id: string, t: string, containerId: string | null = null): RawElement => ({ id, type: 'text', text: t, containerId, x: 0, y: 0 });
const Q = { id: 'q', title: 'Q' };
const d = (s: string) => `h(${s})`;

describe('extractContext', () => {
  it('labels shapes via bound text and lists free text separately', () => {
    const c = extractContext([box('a'), text('t1', 'API', 'a'), text('t2', 'note')], Q);
    expect(c.components).toMatchObject([{ id: 'a', label: 'API' }]);
    expect(c.texts.map((t) => t.text)).toEqual(['note']);
  });
  it('creates relationships only from explicit bindings, respecting arrowheads', () => {
    const c = extractContext([
      box('a'), box('b'), box('c'), text('la', 'A', 'a'), text('lb', 'B', 'b'),
      { id: 'x1', type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' }, startArrowhead: null, endArrowhead: 'arrow' },
      { id: 'x2', type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' }, startArrowhead: 'arrow', endArrowhead: null },
      { id: 'x3', type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' }, startArrowhead: 'arrow', endArrowhead: 'arrow' },
    ], Q);
    const [r1, r2, r3] = c.relationships;
    expect([r1!.from.id, r1!.to.id, r1!.bidirectional]).toEqual(['a', 'b', false]);
    expect([r2!.from.id, r2!.to.id]).toEqual(['b', 'a']);
    expect(r3!.bidirectional).toBe(true);
    expect(r1!.from.label).toBe('A');
  });
  it('does not invent relationships for unbound/near/deleted targets', () => {
    const c = extractContext([
      box('a', { x: 0 }), box('b', { x: 11 }), box('gone', { isDeleted: true }),
      { id: 'x1', type: 'arrow', startBinding: { elementId: 'a' }, endBinding: null, endArrowhead: 'arrow' },
      { id: 'x2', type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'gone' }, endArrowhead: 'arrow' },
      { id: 'x3', type: 'arrow', startBinding: null, endBinding: null, endArrowhead: 'arrow' },
    ], Q);
    expect(c.relationships).toEqual([]);
    expect(c.arrows.find((a) => a.id === 'x1')).toMatchObject({ fromId: 'a', toId: null });
    expect(c.arrows.find((a) => a.id === 'x2')?.toId).toBeNull();
    expect(c.components.map((x) => x.id)).toEqual(['a', 'b']);
  });
  it('hash canonical form ignores version bookkeeping and deleted elements', () => {
    const a = canonicalDrawing([box('a', { version: 1, versionNonce: 5, updated: 1 }), box('d', { isDeleted: true })], {}, d);
    const b = canonicalDrawing([box('a', { version: 9, versionNonce: 7, updated: 2 })], {}, d);
    expect(a).toBe(b);
    expect(canonicalDrawing([box('a', { x: 5 })], {}, d)).not.toBe(b);
  });
  it('hash covers embedded image contents, not only file ids', () => {
    const img = [{ id: 'i', type: 'image', fileId: 'f1' }];
    const h = (dataURL: string) => canonicalDrawing(img, { f1: { dataURL, mimeType: 'image/png' } }, d);
    expect(h('data:image/png;base64,AAAA')).toBe(h('data:image/png;base64,AAAA'));
    expect(h('data:image/png;base64,AAAA')).not.toBe(h('data:image/png;base64,BBBB'));
  });
});
