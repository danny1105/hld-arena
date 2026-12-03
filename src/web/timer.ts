export interface TimerState { accumulatedMs: number; runningSince: number | null }

export const initialTimer = (): TimerState => ({ accumulatedMs: 0, runningSince: null });

export function elapsedMs(s: TimerState, now: number): number {
  return s.accumulatedMs + (s.runningSince === null ? 0 : Math.max(0, now - s.runningSince));
}
export const startTimer = (s: TimerState, now: number): TimerState =>
  s.runningSince === null ? { ...s, runningSince: now } : s;
export const pauseTimer = (s: TimerState, now: number): TimerState =>
  s.runningSince === null ? s : { accumulatedMs: elapsedMs(s, now), runningSince: null };
export const resetTimer = (): TimerState => initialTimer();

export function formatElapsed(ms: number): string {
  const t = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}
