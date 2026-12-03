import { describe, expect, it } from 'vitest';
import { crc32, inflateSync } from 'node:zlib';
import { syntheticPng } from '../src/review/synthetic';

describe('canary image', () => {
  it('is a valid PNG with correct chunk CRCs and pixel data size', () => {
    const png = syntheticPng();
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    let off = 8, idat = Buffer.alloc(0);
    const types: string[] = [];
    while (off < png.length) {
      const len = png.readUInt32BE(off), type = png.subarray(off + 4, off + 8).toString();
      const data = png.subarray(off + 8, off + 8 + len);
      expect(png.readUInt32BE(off + 8 + len)).toBe(crc32(png.subarray(off + 4, off + 8 + len)) >>> 0);
      if (type === 'IDAT') idat = Buffer.concat([idat, data]);
      types.push(type); off += 12 + len;
    }
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(png.readUInt32BE(16)).toBe(640); expect(png.readUInt32BE(20)).toBe(300);
    expect(inflateSync(idat).length).toBe((640 * 3 + 1) * 300);
  });
});
