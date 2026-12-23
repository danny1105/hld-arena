import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import { TRACKS } from '../../../content/questions';
import { ReportView } from '../report/ReportView';
import type { ReviewView } from '../report/types';
import { pctTone } from '../report/model';
import {
  ASSIST_LABEL, coverageSegments, deltaTone, filterOptions, filterRows, fmtDate, fmtDateTime, fmtDelta, fmtScore, NO_FILTER,
  scoreTone, sortRows, SORT_LABEL, STATUS_LABEL, STATUS_TONE,
  type AttemptItem, type ChartPoint, type ProgressReport, type QuestionProgress, type RowFilter, type SortDir, type SortKey,
} from './model';
import { ScoreChart } from './ScoreChart';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

// ---- small building blocks ---------------------------------------------------------------------

const Stat = ({ label, value, sub, tone }: { label: string; value: string; sub?: ReactNode; tone?: string }) => (
  <article className="card stat">
    <div className="eyebrow">{label}</div>
    <div className={`stat-value${tone ? ` tone-${tone}` : ''}`}>{value}</div>
    {sub && <div className="small muted">{sub}</div>}
  </article>
);

function CoverageCard({ o }: { o: ProgressReport['overview'] }) {
  const seg = coverageSegments(o);
  return (
    <article className="card">
      <h2>Question bank coverage</h2>
      <div className="stack-bar" role="img" aria-label={`${o.completedQuestions} completed, ${o.inProgressQuestions} in progress, ${o.unattemptedQuestions} unattempted of ${o.totalQuestions}`}>
        <span className="seg-completed" style={{ width: `${seg.completed}%` }} />
        <span className="seg-progress" style={{ width: `${seg.inProgress}%` }} />
      </div>
      <div className="legend small">
        <span><i className="dot seg-completed" /> Completed {o.completedQuestions}</span>
        <span><i className="dot seg-progress" /> In progress {o.inProgressQuestions}</span>
        <span><i className="dot seg-none" /> Unattempted {o.unattemptedQuestions}</span>
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>
        <strong>Completed</strong> means at least one successful evaluation, whatever its score. It shows coverage, not proficiency; check the scores below for how well you did.
      </p>
    </article>
  );
}

function BreakdownCard({ b, rubric }: { b: ProgressReport['breakdowns']; rubric: string }) {
  const [dim, setDim] = useState<'difficulty' | 'category' | 'track'>('difficulty');
  const rows = b[dim];
  return (
    <article className="card">
      <h2>Performance by group</h2>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Group by">
          {(['difficulty', 'category', 'track'] as const).map((d) => <button key={d} aria-pressed={dim === d} onClick={() => setDim(d)}>{d[0]!.toUpperCase() + d.slice(1)}</button>)}
        </div>
      </div>
      <table className="comp">
        <thead><tr><th>{dim[0]!.toUpperCase() + dim.slice(1)}</th><th>Completed</th><th style={{ width: '38%' }}>Coverage</th><th title="Average of each completed question's latest score, assisted attempts included">Avg latest (all)</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td>{r.completed} / {r.total}</td>
              <td><div className="track tone-success" aria-hidden="true"><span style={{ width: `${r.total ? (r.completed / r.total) * 100 : 0}%` }} /></div></td>
              <td className={`tone-${scoreTone(r.avgLatestScore)}`}>{fmtScore(r.avgLatestScore)}{r.avgLatestScore !== null && <span className="muted small"> ({r.scoredQuestions})</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted" style={{ marginTop: 10 }}>
        Average of each completed question's latest score on rubric {rubric}, assisted attempts included.{dim === 'track' ? ' A question in several tracks counts in each.' : ''} Unavailable (—) means no comparable score yet.
      </p>
    </article>
  );
}

function TrendCard({ r }: { r: ProgressReport }) {
  const points: ChartPoint[] = r.trend.map((t) => ({ score: t.score, at: t.at, label: t.title, assistance: t.assistance }));
  return (
    <article className="card">
      <h2>Evaluation scores over time</h2>
      {points.length >= 2
        ? <ScoreChart points={points} label="Evaluation scores over time" dataLabel="Question" />
        : <p className="empty">{points.length === 1 ? 'One evaluation so far. A trend needs at least two.' : 'No evaluations yet. Submit a design for review to start your trend.'}</p>}
      <p className="small muted" style={{ marginTop: 10 }}>
        All successful evaluations on rubric {r.rubricVersion}, oldest to newest, including assisted ones (marked differently).
        {r.trendExcluded > 0 && ` ${r.trendExcluded} evaluation${r.trendExcluded === 1 ? '' : 's'} on other rubric versions ${r.trendExcluded === 1 ? 'is' : 'are'} not comparable and left out.`}
      </p>
    </article>
  );
}

// ---- attempt history ---------------------------------------------------------------------------

const INVALID_TEXT = { missing: 'score missing', 'non-finite': 'score not a finite number', 'out-of-range': 'score outside 0 to 100' } as const;

export function AttemptBlock({ a, onOpen }: { a: AttemptItem; onOpen(evaluationId: string): void }) {
  return (
    <div className="attempt">
      <div className="group-title">
        <h3>Attempt {a.number}</h3>
        <span className="badge" title="When this design session was created (the question was drawn), not necessarily when you began drawing">Question drawn {fmtDateTime(a.startedAt)}</span>
        <span className={`badge tone-${a.assistance === 'assisted' ? 'warning' : 'neutral'}`}>{ASSIST_LABEL[a.assistance]}{a.assistance === 'assisted' && a.assistedInteractions > 0 ? ` · ${a.assistedInteractions} trainer request${a.assistedInteractions === 1 ? '' : 's'}` : ''}</span>
        <span className="small muted">{a.submissionCount} submission{a.submissionCount === 1 ? '' : 's'}</span>
      </div>
      {a.evaluations.length === 0 && <p className="empty small">{a.submissionCount === 0 ? 'Drawing started; not submitted yet.' : 'No successful evaluation for this attempt.'}</p>}
      {a.evaluations.map((e) => e.valid ? (
        <div className="finding" key={e.id}>
          <div className="group-title">
            <strong className={`tone-${scoreTone(e.score)}`}>{fmtScore(e.score)}</strong>
            {e.verdict && <span className="badge">{e.verdict}</span>}
            <span className="small muted">{fmtDateTime(e.at)} · rubric {e.rubricVersion}</span>
            {!e.comparable && <span className="badge tone-warning" title="Different rubric version from the latest evaluation; excluded from best score and change">Not comparable</span>}
            <span className="small muted">{ASSIST_LABEL[e.assistance]} submission{e.hintsUsed ? ` · ${e.hintsUsed} hint${e.hintsUsed === 1 ? '' : 's'}` : ''}</span>
          </div>
          {e.summary && <p className="rp-prose clamp small">{e.summary}</p>}
          {e.dimensions.length > 0 && (
            <div className="dims">
              {e.dimensions.map((d) => (
                <div key={d.id} className={`dim${d.applicable ? '' : ' na'}`} title={d.applicable ? `${d.score} / ${d.max}` : 'Not applicable'}>
                  <span className="small">{d.name}</span>
                  <div className={`track tone-${d.applicable ? pctTone(((d.score ?? 0) / d.max) * 100) : 'neutral'}`}><span style={{ width: `${d.applicable ? ((d.score ?? 0) / d.max) * 100 : 0}%` }} /></div>
                  <span className="small muted">{d.applicable ? `${d.score}/${d.max}` : 'N/A'}</span>
                </div>
              ))}
            </div>
          )}
          <div className="actions" style={{ marginTop: 8 }}>
            <button className="btn sm" onClick={() => onOpen(e.id)}>Open evaluation</button>
            <a className="btn sm" href={`/api/submissions/${encodeURIComponent(e.submissionId)}/design.png`} target="_blank" rel="noreferrer">View design</a>
          </div>
        </div>
      ) : (
        <div className="finding" key={e.id}>
          <div className="group-title">
            <span className="badge tone-critical">Invalid score, excluded</span>
            <span className="small muted">{fmtDateTime(e.at)} · rubric {e.rubricVersion} · {INVALID_TEXT[e.invalidReason!]}{e.rawScore !== null ? ` (stored ${e.rawScore})` : ''}</span>
          </div>
          <p className="small muted">The stored record is unchanged. It does not count toward completion, scores, averages, change or the trend.</p>
          <a className="btn sm" href={`/api/submissions/${encodeURIComponent(e.submissionId)}/design.png`} target="_blank" rel="noreferrer">View design</a>
        </div>
      ))}
    </div>
  );
}

export function QuestionDetail({ q, onOpen }: { q: QuestionProgress; onOpen(evaluationId: string): void }) {
  const scored = q.attemptHistory.filter((a) => a.score !== null);
  const points: ChartPoint[] = scored.map((a) => ({
    score: a.score!, label: `Attempt ${a.number}`, assistance: a.assistance,
    at: a.evaluations.filter((e) => e.comparable).at(-1)?.at ?? a.updatedAt,
  }));
  return (
    <div className="detail-panel">
      {q.otherRubricEvaluations > 0 && (
        <p className="tr-stale">{q.otherRubricEvaluations} earlier evaluation{q.otherRubricEvaluations === 1 ? '' : 's'} used a different rubric version. Best score and overall change only compare rubric {q.basisRubric}.</p>
      )}
      {q.invalidEvaluations > 0 && <p className="tr-stale">{q.invalidEvaluations} evaluation record{q.invalidEvaluations === 1 ? ' has' : 's have'} an invalid score and {q.invalidEvaluations === 1 ? 'is' : 'are'} excluded (shown below).</p>}
      <div className="change-lines">
        <div>
          <strong>Independent change: </strong>
          {q.independentImprovement !== null
            ? <span className={`tone-${deltaTone(q.independentImprovement)}`}>{fmtDelta(q.independentImprovement)}</span>
            : <span className="muted">not enough independent history</span>}
          <span className="small muted"> · {q.independentComparableAttempts} independent attempt{q.independentComparableAttempts === 1 ? '' : 's'} with comparable scores{q.independentImprovement === null ? ' (needs 2)' : ''}</span>
        </div>
        <div className="small muted">
          Overall change, including assisted and not-recorded attempts: {fmtDelta(q.improvement)}{q.improvement === null ? ' (needs 2 comparable attempts)' : ''}
        </div>
      </div>
      <h3>Score across attempts</h3>
      {scored.length >= 2
        ? <ScoreChart points={points} label={`Score progression for ${q.title}`} dataLabel="Attempt" />
        : <p className="empty small">Needs at least two attempts with comparable scores to show progression{scored.length === 1 ? ' (one so far)' : ''}.</p>}
      {q.attemptHistory.length === 0
        ? <p className="empty">No attempts yet.</p>
        : [...q.attemptHistory].reverse().map((a) => <AttemptBlock key={a.id} a={a} onOpen={onOpen} />)}
    </div>
  );
}

// ---- question table ----------------------------------------------------------------------------

const COLS: { key: SortKey; numeric?: boolean }[] = [
  { key: 'title' }, { key: 'status' }, { key: 'attempts', numeric: true }, { key: 'latestScore', numeric: true },
  { key: 'bestScore', numeric: true }, { key: 'improvement', numeric: true }, { key: 'lastActivity' },
];

/** Start / Practice again label for the per-question action. Unattempted questions start; anything with attempts is a fresh retry. */
export const startLabel = (q: Pick<QuestionProgress, 'status'>) => (q.status === 'unattempted' ? 'Start' : 'Practice again');

function QuestionTable({ rows, showFilters, onOpen, onStart, startingId }: {
  rows: QuestionProgress[]; showFilters: boolean; onOpen(evaluationId: string, title: string): void;
  /** Only passed for active questions: retired questions never get a Start action. */
  onStart?(questionId: string): void; startingId?: string | null;
}) {
  const [filter, setFilter] = useState<RowFilter>(NO_FILTER);
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'title', dir: 'asc' });
  const [open, setOpen] = useState<string | null>(null);
  const opts = filterOptions(rows);
  const shown = sortRows(filterRows(rows, filter), sort.key, sort.dir);
  const set = (p: Partial<RowFilter>) => setFilter((f) => ({ ...f, ...p }));
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'title' ? 'asc' : 'desc' }));
  const trackIds = [...new Set(rows.flatMap((q) => q.tracks))];
  const cols = COLS.length + (onStart ? 1 : 0);
  return (
    <>
      {showFilters && (
        <div className="toolbar" role="group" aria-label="Filter questions">
          <label className="small muted">Status{' '}
            <select className="btn sm" value={filter.status} onChange={(e) => set({ status: e.target.value as RowFilter['status'] })}>
              <option value="all">All</option>{(['unattempted', 'attempted', 'completed'] as const).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select></label>
          <label className="small muted">Difficulty{' '}
            <select className="btn sm" value={filter.difficulty} onChange={(e) => set({ difficulty: e.target.value })}>
              <option value="all">All</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
            </select></label>
          <label className="small muted">Category{' '}
            <select className="btn sm" value={filter.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="all">All</option>{opts.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>
          <label className="small muted">Track{' '}
            <select className="btn sm" value={filter.track} onChange={(e) => set({ track: e.target.value })}>
              <option value="all">All</option>{TRACKS.filter((t) => trackIds.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select></label>
          <span className="small muted">{shown.length} of {rows.length}</span>
          {JSON.stringify(filter) !== JSON.stringify(NO_FILTER) && <button className="btn sm" onClick={() => setFilter(NO_FILTER)}>Clear filters</button>}
        </div>
      )}
      <p className="small muted">Latest and Best include assisted attempts. Indep. change compares independent attempts only, and needs two of them.</p>
      <div style={{ overflowX: 'auto' }}>
        <table className="comp prog">
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <button className="th-btn" onClick={() => sortBy(c.key)}>{SORT_LABEL[c.key]}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>
                </th>
              ))}
              {onStart && <th><span className="small muted">Practice</span></th>}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={cols} className="empty">No questions match these filters.</td></tr>}
            {shown.map((q) => (
              <Fragment key={q.id}>
                <tr>
                  <td>
                    <button className="th-btn title-btn" aria-expanded={open === q.id} onClick={() => setOpen(open === q.id ? null : q.id)}>{open === q.id ? '▾' : '▸'} {q.title}</button>
                    <div className="small muted">{q.category} · {q.difficulty}</div>
                  </td>
                  <td><span className={`badge tone-${STATUS_TONE[q.status]}`}>{STATUS_LABEL[q.status]}</span></td>
                  <td>{q.attempts}</td>
                  <td className={`tone-${scoreTone(q.latestScore)}`}>
                    {fmtScore(q.latestScore)}
                    {q.latestScore !== null && q.latestAssistance !== 'independent' && <span className="badge tone-neutral" style={{ marginLeft: 6 }} title="The latest score came from an attempt that was not recorded as independent">{q.latestAssistance === 'assisted' ? 'assisted' : 'not recorded'}</span>}
                  </td>
                  <td className={`tone-${scoreTone(q.bestScore)}`}>{fmtScore(q.bestScore)}</td>
                  <td className={`tone-${deltaTone(q.independentImprovement)}`} title={q.independentImprovement === null ? 'Needs two independent attempts with comparable scores' : `Across ${q.independentComparableAttempts} independent attempts`}>{fmtDelta(q.independentImprovement)}</td>
                  <td>{fmtDate(q.lastActivity)}</td>
                  {onStart && (
                    <td className="act">
                      <button className="btn sm" disabled={startingId != null} aria-label={`${startLabel(q)}: ${q.title}`} onClick={() => onStart(q.id)}>
                        {startingId === q.id ? 'Starting…' : startLabel(q)}
                      </button>
                    </td>
                  )}
                </tr>
                {open === q.id && <tr><td colSpan={cols}><QuestionDetail q={q} onOpen={(id) => onOpen(id, q.title)} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---- page --------------------------------------------------------------------------------------

export function ProgressView({ report: initial = null, onStart }: {
  report?: ProgressReport | null;
  /** Starts a fresh attempt at this exact question (by stable id). Resolves once the attempt was started, cancelled or blocked. */
  onStart?(questionId: string): Promise<void>;
}) {
  const [report, setReport] = useState<ProgressReport | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ review: ReviewView; title: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [startingId, setStartingId] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    getJson<ProgressReport>('/api/progress').then(setReport).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => { if (!initial) load(); }, [initial, load]);

  // Read-only: fetches a stored evaluation; never starts a review.
  const openEvaluation = async (id: string, title: string) => {
    setOpening(true);
    try { setViewing({ review: await getJson<ReviewView>(`/api/reviews/${encodeURIComponent(id)}`), title }); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setOpening(false); }
  };

  const start = onStart && (async (id: string) => {
    if (startingId) return;
    setStartingId(id);
    try { await onStart(id); } finally { setStartingId(null); }
  });

  if (viewing) {
    return (
      <ReportView
        title={viewing.title} review={viewing.review} readOnly backLabel="Back to Progress"
        onBackToCanvas={() => setViewing(null)} onImprove={() => undefined} onNewInterview={() => undefined} onCancel={() => undefined} onRetry={() => undefined}
      />
    );
  }

  const o = report?.overview;
  return (
    <div className="rp" role="region" aria-label="Progress">
      <main className="rp-shell">
        <div className="rp-heading">
          <div>
            <div className="eyebrow">Preparation progress</div>
            <h1>Progress</h1>
            <span className="muted">Derived from your saved design sessions and evaluations. Nothing here starts an AI review.</span>
          </div>
          <div className="actions"><button className="btn lg" onClick={load}>Refresh</button></div>
        </div>

        {error && <article className="card status-card" role="alert"><h2 className="tone-critical">Could not load progress</h2><p>{error}</p><button className="btn" onClick={load}>Try again</button></article>}
        {!report && !error && <p className="empty" role="status">Loading progress…</p>}
        {opening && <p className="small muted" role="status">Opening evaluation…</p>}

        {report && o && (
          <>
            {o.invalidEvaluations > 0 && (
              <p className="note" role="note">
                {o.invalidEvaluations} completed evaluation record{o.invalidEvaluations === 1 ? ' has' : 's have'} a missing or out-of-range score and {o.invalidEvaluations === 1 ? 'is' : 'are'} excluded from every figure on this page.
                The stored records are untouched and are listed in the attempt history of the affected question.
              </p>
            )}
            <section className="stats" aria-label="Summary">
              <Stat label="Questions in bank" value={String(o.totalQuestions)} />
              <Stat label="Attempted" value={String(o.attemptedQuestions)} sub={`${o.unattemptedQuestions} unattempted`} />
              <Stat label="Completed" value={String(o.completedQuestions)} sub="≥ 1 successful evaluation" tone="success" />
              <Stat label="Remaining" value={String(o.remainingQuestions)} sub="not yet completed" />
              <Stat label="Completion" value={`${o.completionPct}%`} sub={`${o.completedQuestions} of ${o.totalQuestions}`} />
              <Stat label="Design attempts" value={String(o.totalAttempts)} sub={o.retiredQuestions ? `${o.attemptsOnRetiredQuestions} on questions no longer in the bank` : `${o.totalEvaluations} evaluation${o.totalEvaluations === 1 ? '' : 's'}`} />
              <Stat label="Avg latest score (all)" value={fmtScore(o.avgLatestScore)} tone={scoreTone(o.avgLatestScore)}
                sub={(
                  <>
                    {o.avgLatestScore === null ? 'no comparable scores yet' : `${o.scoredQuestions} question${o.scoredQuestions === 1 ? '' : 's'}, assisted included${o.excludedFromAverage ? ` · ${o.excludedFromAverage} on another rubric excluded` : ''}`}
                    <br />
                    {o.independentAvgLatestScore === null
                      ? <>Independent only: <strong>—</strong> not enough independent evaluations</>
                      : <>Independent only: <strong className={`tone-${scoreTone(o.independentAvgLatestScore)}`}>{fmtScore(o.independentAvgLatestScore)}</strong> ({o.independentScoredQuestions} question{o.independentScoredQuestions === 1 ? '' : 's'})</>}
                  </>
                )} />
              <Stat label="Independent / assisted" value={`${o.independentAttempts} / ${o.assistedAttempts}`} sub={o.unknownAssistanceAttempts ? `${o.unknownAssistanceAttempts} not recorded` : 'attempts'} />
            </section>

            <div className="layout" style={{ marginBottom: 16 }}>
              <div className="stack"><CoverageCard o={o} /><TrendCard r={report} /></div>
              <BreakdownCard b={report.breakdowns} rubric={report.rubricVersion} />
            </div>

            <article className="card">
              <h2>Questions</h2>
              <QuestionTable rows={report.questions} showFilters onOpen={(id, t) => void openEvaluation(id, t)} onStart={start ? (id) => void start(id) : undefined} startingId={startingId} />
            </article>

            {report.retired.length > 0 && (
              <article className="card" style={{ marginTop: 16 }}>
                <h2>No longer in the question bank</h2>
                <p className="small muted">These questions were removed from the bank, but your attempts and evaluations are kept. They count toward total attempts, not toward bank coverage.</p>
                <QuestionTable rows={report.retired} showFilters={false} onOpen={(id, t) => void openEvaluation(id, t)} />
              </article>
            )}
          </>
        )}
      </main>
    </div>
  );
}
