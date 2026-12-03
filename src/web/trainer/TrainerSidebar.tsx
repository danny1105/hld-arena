import {
  ACTION_LABEL, ASSESSMENT_LABEL, availability, costLine, depthLabel, displayed, history, isStale, MAX_DEPTH,
  type Action, type TrainerState, type TrainerView,
} from './model';

export const CapIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M22 9 12 4 2 9l10 5 10-5Z" /><path d="M6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5" /><path d="M22 9v6" />
  </svg>
);

export interface TrainerSidebarProps {
  state: TrainerState | null;
  selectedId: string | null;
  requesting: boolean;
  locked: boolean;
  error: string | null;
  notice?: string | null;
  /** id -> element signature at request time, and the current one, for live stale detection. */
  requestSigs: Record<string, string>;
  currentSig: string;
  onAuthorize(): void;
  onRevoke(): void;
  onRequest(a: Action): void;
  onCancel(): void;
  onSelect(id: string): void;
  onClose(): void;
}

function Response({ i, stale }: { i: TrainerView; stale: boolean }) {
  const r = i.response;
  if (i.status === 'PENDING' || i.status === 'RUNNING') {
    return <div className="tr-loading" role="status"><span className="tr-dot" /> Thinking about your design… <small className="muted">You can keep drawing.</small></div>;
  }
  if (i.status !== 'COMPLETED' || !r) {
    return (
      <div className="tr-error" role="alert">
        <strong>{ACTION_LABEL[i.action]} {i.status.toLowerCase()}.</strong>{' '}
        {i.error && <span className="rp-prose">{i.error.message}</span>}
        {i.canRetry && <div className="small muted" style={{ marginTop: 4 }}>Nothing was retried automatically. Press the same button again to retry.</div>}
      </div>
    );
  }
  return (
    <div className="tr-response">
      {stale && <div className="tr-stale">Based on an earlier version of your design.</div>}
      <div className="tr-meta">
        <span className="badge">{ACTION_LABEL[i.action]}</span>
        <span className="chip">{r.topic}</span>
        {i.action !== 'direction' && (
          <span className="tr-depth" aria-label={depthLabel(i.depth)} title={depthLabel(i.depth)}>
            {Array.from({ length: MAX_DEPTH }, (_, n) => <span key={n} className={n < (i.depth ?? 0) ? 'on' : ''} />)}
            <small className="muted">{depthLabel(i.depth)}</small>
          </span>
        )}
      </div>
      <h3>{r.title}</h3>
      <p className="rp-prose">{r.text}</p>
      {r.explanation && <p className="rp-prose muted">{r.explanation}</p>}
      {r.direction && (
        <div className="tr-direction">
          <div><span className={`badge tr-${r.direction.assessment}`}>{ASSESSMENT_LABEL[r.direction.assessment] ?? r.direction.assessment}</span></div>
          {r.direction.positive && <p className="rp-prose"><span className="check">✓</span>{r.direction.positive}</p>}
          <p className="rp-prose"><strong>Consider next:</strong> {r.direction.nextConsideration}</p>
        </div>
      )}
      {r.topicAddressed && <p className="small tone-success">This topic looks addressed in your design.</p>}
      {r.componentRefs.length > 0 && <div className="chips" aria-label="Relevant components">{r.componentRefs.map((c, n) => <span key={n} className="chip">{c}</span>)}</div>}
    </div>
  );
}

export function TrainerSidebar(p: TrainerSidebarProps) {
  const s = p.state;
  const can = availability(s, { locked: p.locked, requesting: p.requesting });
  const shown = displayed(s, p.selectedId);
  const past = history(s, shown?.id ?? null);
  const stale = shown ? isStale(shown, { requestSig: p.requestSigs[shown.id], currentSig: p.currentSig }) : false;
  const btn = (a: Action, label: string, primary = false) => (
    <button className={`btn${primary ? ' primary' : ''}`} disabled={!can[a].enabled} title={can[a].reason} onClick={() => p.onRequest(a)}>{label}</button>
  );
  return (
    <aside className="trainer" aria-label="AI Trainer">
      <div className="tr-head">
        <CapIcon size={20} />
        <div style={{ flex: 1 }}><strong>AI Trainer</strong><div className="small muted">Guidance without revealing the solution.</div></div>
        <button className="btn sm" aria-label="Close trainer" onClick={p.onClose}>✕</button>
      </div>
      <div className="tr-body">
        {!shown && (
          <div className="tr-intro">
            <h3>Need a little guidance?</h3>
            <p className="muted">Request a hint based on your current architecture. I'll help you think through one important consideration at a time.</p>
          </div>
        )}
        {s && !s.authorized && (
          <div className="note">
            <strong>Hints use Claude.</strong> Each request runs Claude Sonnet ({s.limits.effort} effort) and may consume usage — about ${s.limits.budgetUsd.toFixed(2)} requested per hint (a request, not a hard cap),
            up to {s.limits.maxSuccessful} per interview. Nothing is sent until you press a button.
            <div style={{ marginTop: 8 }}><button className="btn primary" onClick={p.onAuthorize}>Allow trainer for this interview</button></div>
          </div>
        )}
        <div className="tr-actions">
          {btn('hint', 'Get a Hint', true)}
          {btn('deeper', 'Deeper Hint')}
          {btn('direction', 'Check My Direction')}
          {can.cancel && <button className="btn" onClick={p.onCancel}>Cancel Request</button>}
        </div>
        {p.error && <div className="tr-error" role="alert">{p.error}</div>}
        {p.notice && <div className="small muted" role="status">{p.notice}</div>}
        {shown && <Response i={shown} stale={stale} />}
        {past.length > 0 && (
          <div className="tr-history">
            <div className="eyebrow">Previous hints</div>
            <div className="tr-history-list" role="list">
              {past.map((h) => (
                <button key={h.id} role="listitem" className="tr-hist-item" onClick={() => p.onSelect(h.id)}>
                  <span className="badge">{h.action === 'direction' ? 'Check' : `D${h.depth}`}</span> {h.response?.title ?? h.topic}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="tr-foot small muted">
        {s ? <>
          <div>Hints used: <strong>{s.counts.hintsUsed}</strong> · Responses {s.counts.successful}/{s.limits.maxSuccessful}</div>
          <div>Trainer cost (provider-reported): {costLine(s.usage.trainer.usd, s.usage.trainer.unknown)}</div>
          <div>Assistance is on demand; the trainer never runs on its own.</div>
          {s.authorized && <button className="btn sm" style={{ marginTop: 4 }} onClick={p.onRevoke} disabled={p.requesting}>Revoke trainer access</button>}
        </> : 'Loading…'}
      </div>
    </aside>
  );
}
