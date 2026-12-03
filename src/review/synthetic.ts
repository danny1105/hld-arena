// Synthetic test image for the manual canary: facts visible only in pixels, never in any text prompt.
import { crc32, deflateSync } from 'node:zlib';

export const CANARY_CODE = '4817', CANARY_COLOR = 'orange', CANARY_DOTS = 7;
const CODE = CANARY_CODE, DOTS = CANARY_DOTS;

const FONT: Record<string, string[]> = {
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
};

export function syntheticPng(): Buffer {
  const W = 640, H = 300, S = 14;
  const px = Buffer.alloc(W * H * 3, 255);
  const set = (x: number, y: number, [r, g, b]: number[]) => { if (x >= 0 && y >= 0 && x < W && y < H) { const i = (y * W + x) * 3; px[i] = r!; px[i + 1] = g!; px[i + 2] = b!; } };
  for (let y = 60; y < 180; y++) for (let x = 40; x < 160; x++) set(x, y, [255, 140, 0]); // orange square
  [...CODE].forEach((d, n) => FONT[d]!.forEach((row, ry) => [...row].forEach((c, rx) => {
    if (c === '#') for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) set(220 + n * 96 + rx * S + dx, 80 + ry * S + dy, [0, 0, 0]);
  })));
  for (let n = 0; n < DOTS; n++) for (let y = -10; y <= 10; y++) for (let x = -10; x <= 10; x++) if (x * x + y * y <= 100) set(60 + n * 40 + x, 250 + y, [0, 160, 60]);
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3); }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

