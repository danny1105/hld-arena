import { useState } from 'react';
import {
  assistanceDetails, assistanceLabel, categoryRows, classificationLabel, copyQuestionsText, filterFindings, formatCost, formatDuration, modelLabel, pad2,
  priorityFindings, RING_R, ringDash, SEVERITIES, severityCounts, tokenLines, TARGET, verdictTone,
  type AssistanceInfo, type SeverityFilterValue, type Tab,
} from './model';
import type { Report, ReviewView } from './types';

type Finding = Report['findings'][number];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const List = ({ items, empty = 'None reported.' }: { items: readonly string[]; empty?: string }) =>
  items.length ? <ul style={{ margin: '4px 0', paddingLeft: 20 }}>{items.map((x, i) => <li key={i} className="rp-prose">{x}</li>)}</ul> : <p className="empty">{empty}</p>;

// ---- summary cards ----------------------------------------------------------------------------

export function ScoreCard({ score, verdict }: { score: number; verdict: string | null }) {
  const tone = verdictTone(verdict);
  const { circumference, dash, gap } = ringDash(score);
  return (
    <article className="card score" aria-label="Overall score">
      <div className="ring" role="img" aria-label={`Score ${score} out of 100`}>
        <svg viewBox="0 0 106 106" aria-hidden="true">
          <circle cx="53" cy="53" r={RING_R} fill="none" stroke="var(--track)" strokeWidth="9" />
          <circle className={`tone-${tone}`} data-testid="ring-arc" cx="53" cy="53" r={RING_R} fill="none" stroke="currentColor" strokeWidth="9"
            strokeLinecap="round" strokeDasharray={`${dash.toFixed(2)} ${gap.toFixed(2)}`} data-circumference={circumference.toFixed(2)} />
        </svg>
        <div className="center"><strong>{score}</strong><span className="muted small">/ 100</span></div>
      </div>
      <div>
        <div className="eyebrow">Overall score</div>
        <div className={`verdict tone-${tone}`}>{verdict ?? '—'}</div>
        <div className="small muted">Target level: {TARGET}</div>
        <div className="small muted">Practice verdict</div>
      </div>
    </article>
  );
}

export function AssessmentCard({ report }: { report: Report }) {
  const e = report.executiveSummary;
  const weak = e.keyWeaknesses.slice(0, 3);
  return (
    <article className="card assessment">
      <div className="eyebrow">Reviewer assessment</div>
      <p className="rp-prose" style={{ margin: '8px 0' }}>{e.overallAssessment}</p>
      {weak.length > 0 && <><h3>Most important weaknesses</h3><List items={weak} /></>}
      <span className="small muted">Maturity: {e.designMaturity} · Staff readiness: {e.staffReadiness.assessment.replace(/_/g, ' ')}</span>
    </article>
  );
}

export function ReviewMetadata({ review, interviewMs, assistance }: { review: ReviewView; interviewMs?: number | null; assistance?: AssistanceInfo | null }) {
  const rows: [string, string][] = [
    ['Review duration', formatDuration(review.durationMs)],
    ['Interview duration', formatDuration(interviewMs ?? null)],
    ['AI assistance', assistanceLabel(assistance)],
    ...assistanceDetails(assistance),
    ['Reported cost', formatCost(review.cost)],
    ...tokenLines(review.usage).map((t): [string, string] => [t.label, t.value]),
    ['Reported model', review.modelsReported.length ? review.modelsReported.join(', ') : 'Not reported'],
    ['Requested model', `${modelLabel(review)} (effort requested, not verified)`],
  ];
  return (
    <article className="card meta" aria-label="Review metadata">
      {rows.map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ textAlign: 'right' }}>{v}</strong></div>)}
    </article>
  );
}

// ---- overview ---------------------------------------------------------------------------------

export function CategoryBreakdown({ report }: { report: Report }) {
  return (
    <article className="card">
      <h2>Category breakdown</h2>
      {categoryRows(report).map((c) => (
        <div key={c.id} className={`metric${c.applicable ? '' : ' na'}`}>
          <div className="line"><span>{c.name}</span><strong>{c.applicable ? `${c.score} / ${c.max}` : 'N/A'}</strong></div>
          {c.applicable
            ? <div className={`track tone-${c.tone}`} role="meter" aria-label={c.name} aria-valuemin={0} aria-valuemax={c.max} aria-valuenow={c.score ?? 0}><span style={{ width: `${c.pct}%` }} /></div>
            : <div className="track" aria-label={`${c.name} not applicable`} />}
          {(!c.applicable || c.explanation) && <div className="why rp-prose">{c.applicable ? c.explanation : `Not applicable: ${c.explanation || 'no explanation given'}`}</div>}
        </div>
      ))}
    </article>
  );
}

export function FindingCard({ f, expanded: initial = false }: { f: Finding; expanded?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="finding" data-severity={f.severity}>
      <div className={`sev ${f.severity}`}>{f.severity}<span className="classification">{classificationLabel(f.classification)}</span></div>
      <h3>{f.title}</h3>
      {f.affectedComponents.length > 0 && <div className="chips" aria-label="Affected components">{f.affectedComponents.map((c, i) => <span key={i} className="chip">{c}</span>)}</div>}
      <p className={`muted rp-prose${open ? '' : ' clamp'}`}>{f.explanation}</p>
      <div className="note"><strong>Recommended fix:</strong> <span className="rp-prose">{f.remediation}</span></div>
      {open && (
        <div className="detail">
          <h4>Supporting evidence</h4><List items={f.evidence} empty="No evidence cited." />
          <h4>Potential production impact</h4><p className="rp-prose">{f.productionImpact}</p>
          <h4>Trade-offs</h4><p className="rp-prose">{f.tradeoffs}</p>
        </div>
      )}
      <button className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show details'}</button>
    </div>
  );
}

export function OverviewTab({ report, go }: { report: Report; go(t: Tab): void }) {
  const e = report.executiveSummary;
  const prio = priorityFindings(report.findings);
  const c = severityCounts(report.findings);
  const steps = [...report.improvements.critical, ...report.improvements.highImpact].slice(0, 3);
  return (
    <div className="layout">
      <div className="stack">
        <CategoryBreakdown report={report} />
        <article className="card"><h2>What you did well</h2>
          {e.keyStrengths.length ? e.keyStrengths.map((s, i) => <div key={i} className="item"><span className="check">✓</span><span className="rp-prose">{s}</span></div>) : <p className="empty">No strengths were reported.</p>}
        </article>
        <article className="card"><h2>Key weaknesses</h2>
          {e.keyWeaknesses.length ? e.keyWeaknesses.map((s, i) => <div key={i} className="item"><span className="cross">!</span><span className="rp-prose">{s}</span></div>) : <p className="empty">No weaknesses were reported.</p>}
        </article>
      </div>
      <div className="stack">
        <article className="card">
          <h2>Priority findings <span className="small muted" style={{ fontWeight: 400 }}>· {c.critical} critical, {c.high} high{c.medium + c.low > 0 ? `, ${c.medium + c.low} other` : ''}</span></h2>
          {prio.length ? prio.map((f, i) => <FindingCard key={i} f={f} />) : <p className="empty">No critical or high findings.</p>}
          <button className="btn" onClick={() => go('findings')}>View all findings ({c.all})</button>
        </article>
        <article className="card"><h2>Next steps</h2>
          {steps.length ? steps.map((s, i) => <div key={i} className="listrow"><span className="num">{pad2(i + 1)}</span><div className="rp-prose">{s}</div></div>) : <p className="empty">No prioritized steps were reported.</p>}
          <button className="btn" onClick={() => go('improvements')}>Open improvement plan</button>
        </article>
      </div>
    </div>
  );
}

// ---- findings ---------------------------------------------------------------------------------

export function SeverityFilter({ value, counts, onChange }: { value: SeverityFilterValue; counts: Record<SeverityFilterValue, number>; onChange(v: SeverityFilterValue): void }) {
  return (
    <div className="seg" role="group" aria-label="Filter by severity">
      {(['all', ...SEVERITIES] as const).map((s) => (
        <button key={s} aria-pressed={value === s} onClick={() => onChange(s)}>{cap(s)} · {counts[s]}</button>
      ))}
    </div>
  );
}

export function FindingsTab({ report, initialFilter = 'all', initialExpanded = false }: { report: Report; initialFilter?: SeverityFilterValue; initialExpanded?: boolean }) {
  const [filter, setFilter] = useState<SeverityFilterValue>(initialFilter);
  const [all, setAll] = useState(initialExpanded);
  const shown = filterFindings(report.findings, filter);
  return (
    <article className="card">
      <h2>All findings</h2>
      <div className="toolbar">
        <SeverityFilter value={filter} counts={severityCounts(report.findings)} onChange={setFilter} />
        <button className="btn sm" onClick={() => setAll(!all)}>{all ? 'Collapse all' : 'Expand all'}</button>
      </div>
      {shown.length ? shown.map((f, i) => <FindingCard key={`${filter}-${all}-${i}`} f={f} expanded={all} />) : <p className="empty">{report.findings.length ? 'No findings with this severity.' : 'No findings were reported.'}</p>}
    </article>
  );
}

// ---- architecture -----------------------------------------------------------------------------

export function ArchitecturePreview({ submissionId, initialZoom = 100 }: { submissionId: string; initialZoom?: number }) {
  const [zoom, setZoom] = useState(initialZoom);
  const [failed, setFailed] = useState(false);
  const base = `/api/submissions/${encodeURIComponent(submissionId)}`;
  return (
    <article className="card">
      <h2>Submitted drawing</h2>
      <div className="toolbar">
        <div className="seg">
          <button aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(25, z - 25))}>−</button>
          <button aria-label="Reset zoom" onClick={() => setZoom(100)}>{zoom}%</button>
          <button aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(400, z + 25))}>+</button>
        </div>
        <a className="btn sm" href={`${base}/design.png`} download="design.png">Download PNG</a>
        <a className="btn sm" href={`${base}/design.excalidraw`} download="design.excalidraw">Download .excalidraw</a>
      </div>
      {failed
        ? <div className="diagram-missing">The stored submission image could not be loaded.</div>
        : <div className="preview"><img src={`${base}/design.png`} alt="Submitted architecture diagram" style={{ width: `${zoom}%` }} onError={() => setFailed(true)} /></div>}
      <p className="small muted" style={{ marginTop: 12 }}>This is the immutable image that was reviewed, not the current editor canvas.</p>
    </article>
  );
}

export function ArchitectureTab({ report, submissionId }: { report: Report; submissionId: string }) {
  const a = report.architectureUnderstanding;
  return (
    <div className="layout">
      <ArchitecturePreview submissionId={submissionId} />
      <div className="stack">
        <article className="card"><h2>Architecture understanding</h2>
          <p className="rp-prose">{a.summary}</p>
          <h3>Components and responsibilities</h3>
          {a.components.length ? <table className="comp"><thead><tr><th>Component</th><th>Responsibility</th></tr></thead><tbody>
            {a.components.map((c, i) => <tr key={i}><td><strong>{c.name}</strong></td><td className="rp-prose">{c.responsibility}</td></tr>)}</tbody></table> : <p className="empty">No components identified.</p>}
          <h3 style={{ marginTop: 14 }}>Request and data flows</h3>
          {a.flows.length ? a.flows.map((f, i) => <p key={i} className="rp-prose"><strong>{f.name}:</strong> {f.description}</p>) : <p className="empty">No flows identified.</p>}
          <h3>Architectural decisions</h3>
          {a.decisions.length ? a.decisions.map((d, i) => <div key={i} className="item"><span className="badge" style={{ marginRight: 8 }}>{d.basis}</span><span className="rp-prose">{d.decision}</span></div>) : <p className="empty">No decisions identified.</p>}
          <h3 style={{ marginTop: 14 }}>Ambiguities</h3><List items={a.ambiguities} />
        </article>
        <article className="card"><h2>Failure scenario analysis</h2>
          {report.failureScenarios.length ? report.failureScenarios.map((s, i) => (
            <div key={i} className="finding">
              <h3>{s.trigger}</h3>
              <p className="rp-prose"><strong>Expected behaviour:</strong> {s.expectedBehavior}</p>
              <div className="detail"><h4>Recovery present</h4><List items={s.recoveryPresent} empty="None identified." />
                <h4>Recovery missing</h4><List items={s.recoveryMissing} empty="None identified." />
                <h4>Data loss / inconsistency risk</h4><p className="rp-prose">{s.dataRisks}</p>
                <h4>Improvements</h4><List items={s.improvements} /></div>
            </div>)) : <p className="empty">No failure scenarios were reported.</p>}
        </article>
      </div>
    </div>
  );
}

// ---- follow-up questions ----------------------------------------------------------------------

export function FollowUpQuestions({ questions }: { questions: readonly string[] }) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyQuestionsText(questions)); setCopied('ok'); } catch { setCopied('fail'); }
    setTimeout(() => setCopied('idle'), 2000);
  };
  return (
    <article className="card">
      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Defend your architecture</h2>
        <button className="btn sm" onClick={() => void copy()}>{copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Copy failed' : 'Copy all questions'}</button>
      </div>
      {questions.length ? questions.map((q, i) => <div key={i} className="listrow"><span className="num">{pad2(i + 1)}</span><div className="rp-prose">{q}</div></div>) : <p className="empty">No follow-up questions were reported.</p>}
    </article>
  );
}

// ---- improvement plan -------------------------------------------------------------------------

export function ImprovementPlan({ report }: { report: Report }) {
  const im = report.improvements;
  const group = (title: string, items: readonly string[], tone: string, empty: string) => (
    <article className="card">
      <div className="group-title"><h2 style={{ margin: 0 }} className={tone}>{title}</h2><span className="badge">{items.length}</span></div>
      {items.length ? items.map((s, i) => <div key={i} className="listrow"><span className="num">{pad2(i + 1)}</span><div className="rp-prose">{s}</div></div>) : <p className="empty">{empty}</p>}
    </article>
  );
  return (
    <div className="layout">
      <div className="stack">
        {group('Critical fixes', im.critical, 'tone-critical', 'No critical fixes reported.')}
        {group('High-impact improvements', im.highImpact, 'tone-warning', 'No high-impact improvements reported.')}
        {group('Optional enhancements', im.optional, '', 'No optional enhancements reported.')}
      </div>
      <div className="stack">
        <article className="card"><h2>Alternative approaches</h2>
          {im.alternatives.length ? im.alternatives.map((a, i) => <div key={i} className="finding"><h3>{a.approach}</h3><p className="muted rp-prose"><strong>Trade-offs:</strong> {a.tradeoffs}</p></div>) : <p className="empty">No alternatives were suggested.</p>}
        </article>
        <article className="card"><h2>Learning recommendations</h2>
          {report.learningRecommendations.length ? report.learningRecommendations.map((l, i) => <div key={i} className="listrow"><span className="num">{pad2(i + 1)}</span><div><strong>{l.concept}</strong><div className="muted small rp-prose">{l.why}</div></div></div>) : <p className="empty">No learning recommendations were reported.</p>}
        </article>
      </div>
    </div>
  );
}
