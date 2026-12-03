import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportView, type ReportViewProps } from '../src/web/report/ReportView';
import { FindingsTab } from '../src/web/report/parts';
import {
  categoryRows, copyQuestionsText, filterFindings, formatCost, formatDuration, ringDash, severityCounts, tabLabels, tokenLines, verdictTone,
} from '../src/web/report/model';
import type { Report, ReviewView } from '../src/web/report/types';
import { interactionState } from '../src/web/lifecycle';
import { validReport } from './fixtures';

const finding = (severity: string, title: string, extra: object = {}) => ({
  title, severity, classification: 'missing_consideration', affectedComponents: ['API Gateway', 'Ledger DB'], evidence: ['label "Ledger"'],
  explanation: `${title} explanation`, productionImpact: `${title} impact`, remediation: `${title} fix`, tradeoffs: `${title} tradeoff`, ...extra,
});
function report(over: Record<string, unknown> = {}, scores: Record<string, number | null> = { security: null, requirements: 1, scalability: 12 }): Report {
  return validReport({
    findings: [finding('low', 'Low one'), finding('critical', 'Crit one'), finding('medium', 'Medium one'), finding('high', 'High one'), finding('critical', 'Crit two')],
    followUpQuestions: ['How do you prevent double charges?', 'What if the ledger write fails?', 'q3', 'q4', 'q5'],
    ...over,
  }, scores) as unknown as Report;
}
function review(over: Partial<ReviewView> = {}, rep: Report | null = report()): ReviewView {
  return {
    id: 'rev1', submissionId: 'sub-123', status: 'COMPLETED', model: 'sonnet', effort: 'high', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:06Z',
    durationMs: 66_000, score: 72.5, verdict: 'Lean Hire', report: rep, usage: { inputTokens: 1200, outputTokens: 8256 },
    cost: { usd: 0.11, kind: 'provider' }, modelsReported: ['claude-sonnet-5-5'], restrictionsVerified: true, error: null, canRetry: false, budgetUsd: 0.3,
    note: 'Verdicts are practice indicators, not predictions of real hiring decisions.', ...over,
  };
}
const noop = () => undefined;
const props = (r: ReviewView, over: Partial<ReportViewProps> = {}): ReportViewProps => ({
  title: 'URL Shortener', review: r, interviewMs: 45 * 60_000, onBackToCanvas: noop, onImprove: noop, onNewInterview: noop, onCancel: noop, onRetry: noop, ...over,
});
const html = (r: ReviewView, over: Partial<ReportViewProps> = {}) => renderToStaticMarkup(<ReportView {...props(r, over)} />);

describe('view model', () => {
  it('score ring geometry is proportional and clamped', () => {
    const c = 2 * Math.PI * 44;
    expect(ringDash(50).dash).toBeCloseTo(c / 2);
    expect(ringDash(9).dash / ringDash(9).circumference).toBeCloseTo(0.09);
    expect(ringDash(150).dash).toBeCloseTo(c);
    expect(ringDash(-5).dash).toBe(0);
  });
  it('semantic tones follow the verdict', () => {
    expect(['Strong Hire', 'Hire', 'Lean Hire', 'Borderline', 'Lean No Hire', 'No Hire', null].map(verdictTone))
      .toEqual(['success', 'success', 'warning', 'warning', 'critical', 'critical', 'neutral']);
  });
  it('category rows keep rubric order, exact scores, and N/A', () => {
    const rows = categoryRows(report());
    expect(rows).toHaveLength(9);
    expect(rows.find((r) => r.id === 'requirements')).toMatchObject({ score: 1, max: 10, applicable: true, pct: 10, tone: 'critical' });
    expect(rows.find((r) => r.id === 'scalability')).toMatchObject({ score: 12, max: 15, pct: 80, tone: 'success' });
    expect(rows.find((r) => r.id === 'security')).toMatchObject({ score: null, applicable: false, pct: 0, tone: 'neutral' });
  });
  it('filters by severity, sorts most severe first, and never hides medium/low under All', () => {
    const f = report().findings;
    expect(severityCounts(f)).toEqual({ all: 5, critical: 2, high: 1, medium: 1, low: 1 });
    expect(filterFindings(f, 'all').map((x) => x.title)).toEqual(['Crit one', 'Crit two', 'High one', 'Medium one', 'Low one']);
    expect(filterFindings(f, 'medium').map((x) => x.title)).toEqual(['Medium one']);
    expect(filterFindings(f, 'critical')).toHaveLength(2);
  });
  it('formats duration, cost and tokens; unknown stays unknown', () => {
    expect(formatDuration(66_000)).toBe('1m 06s');
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(3_900_000)).toBe('1h 05m');
    expect(formatCost({ usd: 0.11, kind: 'provider' })).toBe('$0.1100');
    expect(formatCost({ usd: null, kind: 'unknown' })).toBe('Unknown');
    expect(tokenLines(null)).toEqual([{ label: 'Tokens', value: 'Not reported' }]);
    expect(tokenLines({ outputTokens: 8256 })).toEqual([{ label: 'Output tokens', value: '8,256' }]);
  });
  it('copies questions as a numbered list; tab labels carry counts', () => {
    expect(copyQuestionsText(['a', 'b'])).toBe('1. a\n2. b');
    expect(tabLabels(report())).toMatchObject({ findings: 'Findings · 5', questions: 'Follow-up questions · 5' });
  });
});

describe('report page', () => {
  it('renders the real score, verdict, level, categories and metadata (no sample data)', () => {
    const h = html(review());
    expect(h).toContain('>72.5<');
    expect(h).toContain('Lean Hire');
    expect(h).toContain('Target level: Staff Software Engineer');
    expect(h).toContain('URL Shortener');
    expect(h).toContain('Completed review · Original submission preserved');
    expect((h.match(/role="meter"/g) ?? []).length).toBe(8); // 9 categories, security is N/A
    expect(h).toContain('1 / 10');
    expect(h).toContain('N/A');
    expect(h).toContain('Not applicable:');
    expect(h).toContain('1m 06s');
    expect(h).toContain('45m 00s');
    expect(h).toContain('$0.1100');
    expect(h).toContain('8,256');
    expect(h).toContain('claude-sonnet-5-5');
    expect(h).toContain('effort requested, not verified');
    expect(h).not.toContain('Payment Gateway');
    for (const l of ['Overview', 'Findings · 5', 'Architecture', 'Follow-up questions · 5', 'Improvement plan']) expect(h).toContain(l);
    expect(h).toContain('Back to Canvas');
    expect(h).toContain('Improve Design');
  });
  it('handles missing usage and cost metadata without inventing values', () => {
    const h = html(review({ usage: null, cost: { usd: null, kind: 'unknown' }, modelsReported: [], durationMs: null }), { interviewMs: null });
    expect(h).toContain('Not reported');
    expect(h).toContain('Unknown');
    expect(h).toContain('—');
  });
  it('overview shows priority findings (critical/high only) and next steps from the report', () => {
    const h = html(review());
    expect(h).toContain('Crit one'); expect(h).toContain('High one');
    expect(h).not.toContain('Medium one'); expect(h).not.toContain('Low one');
    expect(h).toContain('View all findings (5)');
    expect(h).toContain('add replica');
    expect(h).toContain('Open improvement plan');
  });
  it('findings tab shows every severity, all fields reachable, and filter buttons with counts', () => {
    const h = html(review(), { initialTab: 'findings' });
    for (const t of ['Crit one', 'Crit two', 'High one', 'Medium one', 'Low one']) expect(h).toContain(t);
    for (const l of ['All · 5', 'Critical · 2', 'High · 1', 'Medium · 1', 'Low · 1']) expect(h).toContain(l);
    expect(h).toContain('Missing consideration');
    expect(h).toContain('API Gateway');
    const open = renderToStaticMarkup(<FindingsTab report={report()} initialExpanded />);
    expect(open).toContain('Medium one impact');
    expect(open).toContain('Low one tradeoff');
  });
  it('filter initial state limits the list', () => {
    const h = renderToStaticMarkup(<FindingsTab report={report()} initialFilter="medium" />);
    expect(h).toContain('Medium one'); expect(h).not.toContain('Crit one');
    expect(renderToStaticMarkup(<FindingsTab report={report({ findings: [] })} />)).toContain('No findings were reported.');
  });
  it('architecture tab uses the immutable stored submission artifacts, not the editor scene', () => {
    const h = html(review(), { initialTab: 'architecture' });
    expect(h).toContain('src="/api/submissions/sub-123/design.png"');
    expect(h).toContain('href="/api/submissions/sub-123/design.png" download="design.png"');
    expect(h).toContain('href="/api/submissions/sub-123/design.excalidraw" download="design.excalidraw"');
    expect(h).toContain('Zoom in'); expect(h).toContain('Zoom out');
    expect(h).toContain('Components and responsibilities');
    expect(h).toContain('Failure scenario analysis');
    expect(h).toContain('DB down');
    expect(h).toContain('failover');
  });
  it('questions and improvement tabs render the stored lists', () => {
    const q = html(review(), { initialTab: 'questions' });
    expect(q).toContain('01'); expect(q).toContain('How do you prevent double charges?'); expect(q).toContain('Copy all questions');
    const p = html(review(), { initialTab: 'improvements' });
    for (const t of ['Critical fixes', 'High-impact improvements', 'Optional enhancements', 'Alternative approaches', 'Learning recommendations', 'replication']) expect(p).toContain(t);
  });
  it('empty sections render a message instead of crashing', () => {
    const empty = report({
      findings: [], failureScenarios: [], learningRecommendations: [],
      architectureUnderstanding: { summary: 's', components: [], flows: [], decisions: [], ambiguities: [] },
      improvements: { critical: [], highImpact: [], optional: [], alternatives: [] },
      executiveSummary: { overallAssessment: 'ok', keyStrengths: [], keyWeaknesses: [], designMaturity: 'mid', staffReadiness: { assessment: 'not_ready', rationale: 'r' } },
    });
    for (const t of ['overview', 'findings', 'architecture', 'questions', 'improvements'] as const) {
      expect(() => html(review({}, empty), { initialTab: t })).not.toThrow();
    }
    expect(html(review({}, empty))).toContain('No strengths were reported.');
    expect(html(review({}, empty), { initialTab: 'architecture' })).toContain('No failure scenarios were reported.');
    expect(html(review({}, empty), { initialTab: 'improvements' })).toContain('No critical fixes reported.');
  });
  it('keeps very long technical text in full and escapes model-generated markup', () => {
    const long = 'x'.repeat(30_000);
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const h = html(review({}, report({ findings: [finding('critical', evil, { explanation: long, tradeoffs: evil })] })), { initialTab: 'findings' });
    expect(h).toContain(long);
    expect(h).not.toContain('<script>alert');
    expect(h).not.toContain('<img src=x');
    expect(h).toContain('&lt;script&gt;');
  });
  it('shows running status with cancel, locked drawing and separate review time', () => {
    const h = html(review({ status: 'RUNNING', report: null, score: null, verdict: null, completedAt: null, durationMs: null }));
    expect(h).toContain('Claude is reviewing your architecture.');
    expect(h).toContain('Cancel Review');
    expect(h).toContain('locked');
    expect(h).toContain('sonnet');
    expect(h).toMatch(/<button[^>]*disabled[^>]*>Improve Design/);
    expect(h).not.toContain('role="tablist"');
  });
  it('shows failure reason with explicit retry and back-to-editing', () => {
    const h = html(review({ status: 'FAILED', report: null, score: null, verdict: null, canRetry: true, error: { code: 'TIMEOUT', message: 'took too long' } }));
    expect(h).toContain('TIMEOUT'); expect(h).toContain('took too long');
    expect(h).toContain('Retry review'); expect(h).toContain('Back to editing');
    expect(html(review({ status: 'FAILED', report: null, score: null, canRetry: false, error: { code: 'X', message: 'm' } }))).not.toContain('Retry review');
  });
});

describe('navigation never starts an AI review', () => {
  it('report components contain no review-starting or mutating requests', () => {
    for (const f of ['ReportView.tsx', 'parts.tsx', 'model.ts']) {
      const src = readFileSync(new URL(`../src/web/report/${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/method:\s*['"](POST|PUT|DELETE|PATCH)['"]/);
      expect(src, f).not.toMatch(/\/review['"`]/);
    }
  });
  it('Back to Canvas keeps the canvas read-only; Improve Design unlocks it; neither is busy', () => {
    expect(interactionState({ submitting: false, reviewStatus: 'COMPLETED', reportOpen: true })).toMatchObject({ canvasViewOnly: true, busy: false });
    expect(interactionState({ submitting: false, reviewStatus: 'COMPLETED', reportOpen: false })).toMatchObject({ canvasViewOnly: false, busy: false });
  });
});

describe('styles', () => {
  const css = readFileSync(new URL('../src/web/styles.css', import.meta.url), 'utf8');
  it('uses the reference tokens, supports dark mode, and is responsive', () => {
    for (const t of ['#f6f7fb', '#202534', '#677084', '#e3e6ee', '#6454d6', '#b42335', '#18794e', '#a45c08']) expect(css.toLowerCase()).toContain(t);
    expect(css).toContain('prefers-color-scheme:dark');
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="light"]');
    expect(css).toContain('max-width:960px');
    expect(css).toContain('max-width:600px');
    expect(css).toContain('border-radius:12px');
  });
});
