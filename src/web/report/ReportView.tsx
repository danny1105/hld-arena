import { useEffect, useState } from 'react';
import { isActive, reviewElapsedMs } from '../lifecycle';
import {
  ArchitectureTab, AssessmentCard, FindingsTab, FollowUpQuestions, ImprovementPlan, OverviewTab, ReviewMetadata, ScoreCard,
} from './parts';
import { assistanceLabel, formatDuration, TABS, tabLabels, TARGET, type AssistanceInfo, type Tab } from './model';
import type { ReviewView } from './types';

export interface ReportViewProps {
  title: string;
  review: ReviewView;
  /** Frozen interview duration (ms) if already known; otherwise read from the submission's metadata.json. */
  interviewMs?: number | null;
  /** Assistance snapshot taken at submission time; read from the submission's metadata.json when omitted. */
  assistance?: AssistanceInfo | null;
  initialTab?: Tab;
  themeLabel?: string;
  onToggleTheme?(): void;
  /** Viewing a stored report from the Progress tab: hides Improve/New Interview, which only make sense for the active interview. */
  readOnly?: boolean;
  backLabel?: string;
  onBackToCanvas(): void;
  onImprove(): void;
  onNewInterview(): void;
  onCancel(): void;
  onRetry(): void;
}

export function ReportView(p: ReportViewProps) {
  const r = p.review;
  const active = isActive(r.status);
  const [tab, setTab] = useState<Tab>(p.initialTab ?? 'overview');
  const [now, setNow] = useState(() => Date.now());
  const [interviewMs, setInterviewMs] = useState<number | null>(p.interviewMs ?? null);
  const [assistance, setAssistance] = useState<AssistanceInfo | null>(p.assistance ?? null);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  // Read-only: the frozen interview duration lives in the immutable submission's metadata. Never starts a review.
  useEffect(() => {
    if (p.interviewMs !== undefined && p.assistance !== undefined) return;
    let live = true;
    fetch(`/api/submissions/${encodeURIComponent(r.submissionId)}/metadata.json`)
      .then((res) => (res.ok ? res.json() : null))
      .then((m: { elapsedMs?: number; assistance?: AssistanceInfo | null } | null) => {
        if (!live || !m) return;
        if (p.interviewMs === undefined && typeof m.elapsedMs === 'number') setInterviewMs(m.elapsedMs);
        if (p.assistance === undefined) setAssistance(m.assistance ?? null);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [r.submissionId, p.interviewMs, p.assistance]);

  const report = r.report;
  const done = r.status === 'COMPLETED' && report && r.score !== null;
  const statusLine = active ? 'Review in progress · Interview timer frozen'
    : r.status === 'COMPLETED' ? 'Completed review · Original submission preserved'
      : `Review ${r.status.toLowerCase()} · Original submission preserved`;

  return (
    <div className="rp" role="region" aria-label="Interview report">
      <div className="rp-top">
        <div className="brand"><b>HLD</b> Arena <span className="muted" style={{ fontWeight: 400, fontSize: 13, marginLeft: 10 }}>/ Interview report</span></div>
        {p.onToggleTheme && <button className="btn sm" onClick={p.onToggleTheme} aria-label="Change theme">Theme: {p.themeLabel}</button>}
      </div>
      <main className="rp-shell">
        <div className="rp-heading">
          <div>
            <div className="eyebrow">System design evaluation · {TARGET}</div>
            <h1>{p.title}</h1>
            <span className="muted">{statusLine}</span>
            <div style={{ marginTop: 6 }}><span className="badge">{assistanceLabel(assistance)}</span></div>
          </div>
          <div className="actions">
            <button className="btn lg" onClick={p.onBackToCanvas}>{p.backLabel ?? 'Back to Canvas'}</button>
            {!p.readOnly && <button className="btn lg primary" disabled={active} onClick={p.onImprove}>Improve Design</button>}
            {!p.readOnly && <button className="btn lg" disabled={active} onClick={p.onNewInterview}>New Interview</button>}
          </div>
        </div>

        {active && (
          <article className="card status-card" role="status">
            <h2>Claude is reviewing your architecture.</h2>
            <p>Review elapsed: <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatDuration(reviewElapsedMs(r, now))}</strong> <span className="muted small">(separate from your interview time{interviewMs !== null ? `, frozen at ${formatDuration(interviewMs)}` : ''})</span></p>
            <p>Requested model: {r.model} · reasoning effort: {r.effort}</p>
            <p>Your submitted architecture is locked while the review runs.</p>
            <button className="btn" onClick={p.onCancel}>Cancel Review</button>
            <p className="small muted" style={{ marginTop: 10 }}>Cancelling stops Claude but cannot reverse usage already incurred. Your drawing and submission are kept.</p>
          </article>
        )}

        {!active && !done && (
          <article className="card status-card" role="alert">
            <h2 className="tone-critical">Review {r.status.toLowerCase()}</h2>
            {r.error && <p className="rp-prose"><strong>{r.error.code}:</strong> {r.error.message}</p>}
            <div className="actions">
              {r.canRetry && <button className="btn primary" onClick={p.onRetry}>Retry review (uses Claude usage)</button>}
              <button className="btn" onClick={p.onImprove}>Back to editing</button>
            </div>
          </article>
        )}

        {done && report && (
          <>
            <section className="summary">
              <ScoreCard score={r.score!} verdict={r.verdict} />
              <AssessmentCard report={report} />
              <ReviewMetadata review={r} interviewMs={interviewMs} assistance={assistance} />
            </section>
            <nav className="tabs" role="tablist" aria-label="Report sections">
              {TABS.map((t) => (
                <button key={t} className={`tab${tab === t ? ' active' : ''}`} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{tabLabels(report)[t]}</button>
              ))}
            </nav>
            <section role="tabpanel" aria-label={tabLabels(report)[tab]}>
              {tab === 'overview' && <OverviewTab report={report} go={setTab} />}
              {tab === 'findings' && <FindingsTab report={report} />}
              {tab === 'architecture' && <ArchitectureTab report={report} submissionId={r.submissionId} />}
              {tab === 'questions' && <FollowUpQuestions questions={report.followUpQuestions} />}
              {tab === 'improvements' && <ImprovementPlan report={report} />}
            </section>
          </>
        )}

        <div className="footer">
          Provider-reported model: {r.modelsReported.length ? r.modelsReported.join(', ') : 'not reported'} · {r.effort} effort requested, not independently verified. {r.note} Opening or browsing this report never starts an AI review.
        </div>
      </main>
    </div>
  );
}
