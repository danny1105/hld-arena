import { describe, expect, it } from 'vitest';
import { elapsedMs, formatElapsed, initialTimer, pauseTimer, startTimer } from '../src/web/timer';

describe('timer', () => {
  it('accumulates across pause/resume', () => {
    let s = startTimer(initialTimer(), 1000);
    expect(elapsedMs(s, 3000)).toBe(2000);
    s = pauseTimer(s, 3000);
    expect(elapsedMs(s, 9000)).toBe(2000);
    s = startTimer(s, 10000);
    expect(elapsedMs(s, 11500)).toBe(3500);
  });
  it('ignores clock going backwards and double start/pause', () => {
    const s = startTimer(initialTimer(), 1000);
    expect(startTimer(s, 5000)).toBe(s);
    expect(elapsedMs(s, 500)).toBe(0);
    const p = pauseTimer(s, 2000);
    expect(pauseTimer(p, 3000)).toBe(p);
  });
  it('formats', () => {
    expect(formatElapsed(0)).toBe('00:00');
    expect(formatElapsed(65_000)).toBe('01:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
  });
});
