import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TrainerSidebar, type TrainerSidebarProps } from '../src/web/trainer/TrainerSidebar';
import { activeInteraction, availability, displayed, history, isStale, type TrainerState, type TrainerView } from '../src/web/trainer/model';
import { ReportView } from '../src/web/report/ReportView';
import { assistanceDetails, assistanceLabel, type AssistanceInfo } from '../src/web/report/model';
import type { ReviewView } from '../src/web/report/types';
import { validReport, validTrainer } from './fixtures';

const view = (over: Partial<TrainerView> = {}): TrainerView => ({
  id: 'i1', interviewId: 'iv', action: 'hint', status: 'COMPLETED', topic: 'Idempotency', depth: 1, createdAt: '', startedAt: '', completedAt: '', elapsedMs: 0,
  response: validTrainer('hint', 1) as never, draftHash: 'h', stale: false, model: 'sonnet', effort: 'medium', modelsReported: [], usage: null,
  cost: { usd: 0.01, kind: 'provider' }, error: null, canRetry: false, ...over,
});
const st = (over: Partial<TrainerState> = {}, interactions: TrainerView[] = []): TrainerState => ({
  authorized: true, interactions, current: null,
  counts: { successful: interactions.filter((i) => i.status === 'COMPLETED').length, hintsUsed: interactions.filter((i) => i.status === 'COMPLETED' && i.action !== 'direction').length, attempts: interactions.length },
  limits: { maxSuccessful: 10, maxAttempts: 15, budgetUsd: 0.03, effort: 'medium', model: 'sonnet' },
  usage: { trainer: { usd: null, unknown: 0 }, reviewer: { usd: null, unknown: 0 } },
  assistance: { classification: 'independent', hintsUsed: 0, totalInteractions: 0, depthDistribution: {}, topics: [], costUsd: null, costKnownFor: 0 },
  ...over,
} as TrainerState);
const noop = () => undefined;
const props = (state: TrainerState | null, over: Partial<TrainerSidebarProps> = {}): TrainerSidebarProps => ({
  state, selectedId: null, requesting: false, locked: false, error: null, requestSigs: {}, currentSig: '', onAuthorize: noop, onRevoke: noop, onRequest: noop, onCancel: noop, onSelect: noop, onClose: noop, ...over,
});
const html = (state: TrainerState | null, over: Partial<TrainerSidebarProps> = {}) => renderToStaticMarkup(<TrainerSidebar {...props(state, over)} />);
const btnDisabled = (h: string, label: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`).test(h) || new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`).test(h);

describe('sidebar content', () => {
  it('shows the header, subtitle and the initial guidance state', () => {
    const h = html(st());
    expect(h).toContain('AI Trainer');
    expect(h).toContain('Guidance without revealing the solution.');
    expect(h).toContain('Need a little guidance?');
    expect(h).toContain("Request a hint based on your current architecture. I&#x27;ll help you think through one important consideration at a time.");
    expect(h).toContain('aria-label="Close trainer"');
    expect(h).toContain('<svg'); // graduation cap icon
    for (const l of ['Get a Hint', 'Deeper Hint', 'Check My Direction']) expect(h).toContain(l);
  });
  it('asks for explicit usage authorization before the first request, and offers to revoke afterwards', () => {
    const un = html(st({ authorized: false }));
    expect(un).toContain('Allow trainer for this interview');
    expect(un).toContain('may consume usage');
    expect(un).toContain('$0.03');
    expect(btnDisabled(un, 'Get a Hint')).toBe(true);
    const ok = html(st());
    expect(ok).not.toContain('Allow trainer for this interview');
    expect(ok).toContain('Revoke trainer access');
  });
  it('shows topic, depth indicator, text, component references and the footer', () => {
    const h = html(st({ current: { id: 'i1', topic: 'Idempotency', depth: 1, deeperAvailable: true } }, [view()]));
    expect(h).toContain('Idempotency'); expect(h).toContain('Depth 1 of 3');
    expect(h).toContain('duplicate of the first one');
    expect(h).toContain('API Gateway');
    expect(h).toContain('Hints used: <strong>1</strong>');
    expect(h).toContain('Cost unknown');
    expect(h).toContain('on demand');
    expect(h).not.toContain('Need a little guidance?');
  });
  it('renders provider-reported trainer cost when available', () => {
    expect(html(st({ usage: { trainer: { usd: 0.0123, unknown: 0 }, reviewer: { usd: 0.2, unknown: 0 } } }, [view()]))).toContain('$0.0123');
  });
  it('direction checks show assessment, positive point and one next consideration, with no score', () => {
    const h = html(st({}, [view({ action: 'direction', depth: null, response: validTrainer('direction') as never })]));
    expect(h).toContain('Reasonable'); expect(h).toContain('Clear separation'); expect(h).toContain('Consider next');
    expect(h).not.toMatch(/score|verdict/i);
  });
  it('labels stale responses, from the server flag or from a live local edit, but keeps them visible', () => {
    expect(html(st({}, [view({ stale: true })]))).toContain('Based on an earlier version of your design.');
    expect(html(st({}, [view()]), { requestSigs: { i1: 'a' }, currentSig: 'b' })).toContain('Based on an earlier version of your design.');
    const fresh = html(st({}, [view()]), { requestSigs: { i1: 'a' }, currentSig: 'a' });
    expect(fresh).not.toContain('earlier version'); expect(fresh).toContain('duplicate of the first one');
    expect(isStale({ id: 'x', stale: false, status: 'RUNNING' }, { requestSig: 'a', currentSig: 'b' })).toBe(false);
  });
  it('escapes model-generated text', () => {
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const h = html(st({}, [view({ response: validTrainer('hint', 1, 'T', { title: evil, text: `${evil} ${'word '.repeat(20)}`, componentRefs: [evil] }) as never })]));
    expect(h).not.toContain('<script>'); expect(h).not.toContain('<img src=x');
    expect(h).toContain('&lt;script&gt;');
  });
  it('keeps previous hints in a compact history and lets the user select them locally', () => {
    const a = view({ id: 'a', response: validTrainer('hint', 1, 'Sharding', { title: 'First hint' }) as never });
    const b = view({ id: 'b', response: validTrainer('hint', 1, 'Caching', { title: 'Second hint' }) as never });
    const s = st({}, [a, b]);
    const h = html(s);
    expect(h).toContain('Previous hints'); expect(h).toContain('First hint'); expect(h).toContain('Second hint');
    expect(displayed(s, null)?.id).toBe('b'); expect(displayed(s, 'a')?.id).toBe('a');
    expect(history(s, 'b').map((x) => x.id)).toEqual(['a']);
    expect(h).toContain('role="list"');
  });
  it('shows a loading state with cancel while running, without a fabricated progress percentage', () => {
    const h = html(st({}, [view({ status: 'RUNNING', response: null })]));
    expect(h).toContain('role="status"'); expect(h).toContain('keep drawing');
    expect(h).toContain('Cancel Request');
    expect(h).not.toMatch(/\d+\s?%/);
    for (const l of ['Get a Hint', 'Deeper Hint', 'Check My Direction']) expect(btnDisabled(h, l)).toBe(true);
  });
  it('shows actionable failures and never retries automatically', () => {
    const h = html(st({}, [view({ status: 'FAILED', response: null, canRetry: true, error: { code: 'TIMEOUT', message: 'Took too long' } })]));
    expect(h).toContain('failed'); expect(h).toContain('Took too long'); expect(h).toContain('Nothing was retried automatically');
    expect(btnDisabled(h, 'Get a Hint')).toBe(false);
    expect(html(st(), { error: 'Trainer limit reached' })).toContain('Trainer limit reached');
  });
});

describe('action availability', () => {
  const done = view();
  const cur = (depth: number) => ({ id: 'i1', topic: 'T', depth, deeperAvailable: depth < 3 });
  it('deeper needs an existing hint and is disabled at maximum depth', () => {
    const o = { locked: false, requesting: false };
    expect(availability(st(), o).deeper).toMatchObject({ enabled: false });
    expect(availability(st({ current: cur(1) }, [done]), o).deeper.enabled).toBe(true);
    expect(availability(st({ current: cur(3) }, [done]), o).deeper).toMatchObject({ enabled: false, reason: 'This topic is at maximum depth.' });
  });
  it('is disabled while locked by submission/review, while requesting, and at usage limits', () => {
    expect(availability(st({ current: cur(1) }, [done]), { locked: true, requesting: false }).hint.enabled).toBe(false);
    expect(availability(st(), { locked: false, requesting: true }).hint.enabled).toBe(false);
    expect(availability(st(), { locked: false, requesting: false }).cancel).toBe(false);
    expect(availability(st(), { locked: false, requesting: true }).cancel).toBe(true);
    const limited = st({ counts: { successful: 10, hintsUsed: 10, attempts: 10 } });
    expect(availability(limited, { locked: false, requesting: false }).direction.enabled).toBe(false);
    expect(availability(st({ counts: { successful: 3, hintsUsed: 3, attempts: 15 } }), { locked: false, requesting: false }).hint.reason).toMatch(/Attempt limit/);
    expect(availability(null, { locked: false, requesting: false }).hint.enabled).toBe(false);
  });
  it('finds the active interaction', () => {
    expect(activeInteraction(st({}, [view({ status: 'PENDING' })]))?.id).toBe('i1');
    expect(activeInteraction(st({}, [view()]))).toBeNull();
  });
});

describe('App wiring (static guards)', () => {
  const app = readFileSync(new URL('../src/web/App.tsx', import.meta.url), 'utf8');
  it('the trainer is hidden by default and Excalidraw is a single, unconditional instance (never remounted)', () => {
    expect(app).toMatch(/const \[showTrainer, setShowTrainer\] = useState\(false\)/);
    expect((app.match(/<Excalidraw/g) ?? []).length).toBe(1);
    const before = app.slice(0, app.indexOf('<Excalidraw'));
    expect(before.slice(before.lastIndexOf('showTrainer'))).not.toMatch(/showTrainer\s*&&\s*\(\s*<Excalidraw/);
    expect(app).toContain('Show Trainer'); expect(app).toContain('Hide Trainer');
    expect(app).toMatch(/dispatchEvent\(new Event\('resize'\)\)/);
  });
  it('only the explicit request handler can start a trainer request', () => {
    expect((app.match(/trainer\/request/g) ?? []).length).toBe(1);
    const fn = app.slice(app.indexOf('const requestTrainer'), app.indexOf('const cancelTrainer'));
    expect(fn).toContain('trainer/request');
    // the only caller is the sidebar's button callback; no effect, timer, autosave or restore path uses it
    const rest = app.replace(fn, '');
    expect(rest.match(/requestTrainer\(/g)).toHaveLength(1);
    expect(rest).toMatch(/onRequest=\{\(a\) => void requestTrainer\(a\)\}/);
  });
});

describe('assistance in the report', () => {
  const a = (over: Partial<AssistanceInfo> = {}): AssistanceInfo => ({ classification: 'assisted', hintsUsed: 3, totalInteractions: 4, depthDistribution: { '1': 2, '2': 1, '3': 0 }, topics: ['Idempotency', 'Sharding'], costUsd: 0.05, costKnownFor: 4, ...over });
  const review: ReviewView = {
    id: 'r', submissionId: 's', status: 'COMPLETED', model: 'sonnet', effort: 'high', startedAt: null, completedAt: null, durationMs: 1000, score: 70, verdict: 'Lean Hire',
    report: validReport() as never, usage: null, cost: { usd: null, kind: 'unknown' }, modelsReported: [], restrictionsVerified: null, error: null, canRetry: false, budgetUsd: 0.3, note: 'n',
  };
  const html2 = (assistance: AssistanceInfo | null) => renderToStaticMarkup(<ReportView title="T" review={review} interviewMs={1000} assistance={assistance}
    onBackToCanvas={noop} onImprove={noop} onNewInterview={noop} onCancel={noop} onRetry={noop} />);
  it('labels independent and assisted attempts', () => {
    expect(assistanceLabel(a({ classification: 'independent', hintsUsed: 0, totalInteractions: 0 }))).toBe('Independent attempt · No AI assistance');
    expect(assistanceLabel(a({ totalInteractions: 3 }))).toBe('Assisted attempt · 3 hints used');
    expect(assistanceLabel(a())).toBe('Assisted attempt · 3 hints used · 1 direction check');
    expect(assistanceLabel(a({ hintsUsed: 1, totalInteractions: 1 }))).toBe('Assisted attempt · 1 hint used');
    expect(assistanceLabel(null)).toBe('Assistance not recorded');
    expect(assistanceDetails(a()).map(([k]) => k)).toEqual(['Hint depths', 'Topics explored', 'Trainer cost']);
    expect(assistanceDetails(a({ classification: 'independent' }))).toEqual([]);
  });
  it('the dashboard shows it without changing the score', () => {
    const assisted = html2(a({ totalInteractions: 3 }));
    expect(assisted).toContain('Assisted attempt · 3 hints used');
    expect(assisted).toContain('Idempotency, Sharding');
    expect(html2(a({ classification: 'independent', hintsUsed: 0, totalInteractions: 0 }))).toContain('Independent attempt · No AI assistance');
    const strip = (h: string) => h.replace(/Assist[^<]*/g, '').replace(/Independent attempt[^<]*/g, '');
    expect(assisted).toContain('>70<');
    expect(strip(html2(null))).toContain('>70<');
  });
});

describe('theme compatibility', () => {
  const css = readFileSync(new URL('../src/web/styles.css', import.meta.url), 'utf8');
  it('trainer styles use theme variables only, so light and dark both work', () => {
    const block = css.slice(css.indexOf('/* work area + AI trainer sidebar */'));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(block).toContain('var(--card)'); expect(block).toContain('var(--line)'); expect(block).toContain('var(--accent)');
    expect(block).toContain('@media(max-width:760px)');
    expect(block).toContain('prefers-reduced-motion');
  });
});

describe('track filter wiring and prompt', () => {
  const app = readFileSync(new URL('../src/web/App.tsx', import.meta.url), 'utf8');
  it('random New Question uses the selected track (now chosen in the selector); the choice is remembered locally and validated', () => {
    const picker = readFileSync(new URL('../src/web/practice/QuestionPicker.tsx', import.meta.url), 'utf8');
    expect(picker).toContain('aria-label="Track filter"');
    expect(picker).toContain('All Tracks');
    expect(app).toContain("onStartRandom={() => void begin({ kind: 'random', track }");
    expect(app).toMatch(/TRACK_IDS\.includes\(v\)/);
    // every session creation (initial load, random, targeted) goes through one request helper
    expect((app.match(/api\/interviews', \{\s*method: 'POST'/g) ?? []).length).toBe(1);
    expect(app).toContain('const createSession');
  });
  it('the trainer prompt asks for content only and no server-known fields', () => {
    const p = readFileSync(new URL('../content/trainer.v2.md', import.meta.url), 'utf8');
    expect(p).toContain('Do not output a type, depth, version');
    expect(p).toMatch(/title: at most 6 words/);
    expect(p).not.toMatch(/schemaVersion "trainer/);
  });
});
