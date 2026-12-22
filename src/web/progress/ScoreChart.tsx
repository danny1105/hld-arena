import { useEffect, useRef, useState } from 'react';
import type { AssistClass } from '../../shared/progress';
import { ASSIST_LABEL, ASSIST_NOTE, chartGeometry, dateAxis, describeChart, fmtDate, fmtScore, type ChartPoint } from './model';

const H = 176;
const PAD = { l: 30, r: 16, t: 12, b: 32 };
const DEFAULT_WIDTH = 480;
const KINDS: AssistClass[] = ['independent', 'assisted', 'unknown'];

/** Marker shape differs by assistance (not colour alone): filled circle, hollow diamond, dashed hollow square. */
function Marker({ kind, x, y }: { kind: AssistClass; x: number; y: number }) {
  if (kind === 'independent') return <circle cx={x} cy={y} r="5" fill="var(--accent)" stroke="var(--card)" strokeWidth="1.5" />;
  if (kind === 'assisted') return <polygon points={`${x},${y - 7} ${x + 7},${y} ${x},${y + 7} ${x - 7},${y}`} fill="var(--card)" stroke="var(--amber)" strokeWidth="2" />;
  return <rect x={x - 5} y={y - 5} width="10" height="10" fill="var(--card)" stroke="var(--muted)" strokeWidth="2" strokeDasharray="2.5 2" />;
}

function Legend({ kinds }: { kinds: AssistClass[] }) {
  return (
    <ul className="legend small" aria-label="Marker legend">
      {kinds.map((k) => (
        <li key={k}>
          <svg className="glyph" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><Marker kind={k} x={8} y={8} /></svg>
          {' '}{ASSIST_LABEL[k]}{k === 'assisted' ? ' (hints used)' : ''}
        </li>
      ))}
    </ul>
  );
}

/** Tracks the rendered width so geometry is computed in real pixels and markers and text never stretch. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

/**
 * Score line over evaluations (oldest to newest, one step per evaluation). Works for one point or repeated dates.
 * Everything shown in the chart is also available as text in the collapsible data table below it.
 */
export function ScoreChart({ points, label, dataLabel = 'Evaluation' }: { points: readonly ChartPoint[]; label: string; dataLabel?: string }) {
  const { ref, width } = useWidth();
  if (points.length === 0) return <p className="empty small">No evaluations to chart.</p>;
  const w = Math.max(240, width);
  const { points: xy, path } = chartGeometry(points.map((p) => p.score), w, H, PAD);
  const yOf = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / 100);
  const kinds = KINDS.filter((k) => points.some((p) => p.assistance === k));
  const axis = dateAxis(points);
  return (
    <div className="chart-wrap" ref={ref}>
      <svg className="chart" width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={describeChart(points, label)}>
        {[0, 50, 100].map((g) => (
          <g key={g}>
            <line x1={PAD.l} x2={w - PAD.r} y1={yOf(g)} y2={yOf(g)} stroke="var(--line)" strokeDasharray={g === 50 ? '3 4' : undefined} />
            <text x={PAD.l - 6} y={yOf(g) + 4} textAnchor="end" fill="var(--muted)" fontSize="11">{g}</text>
          </g>
        ))}
        {xy.length > 1 && <path d={path} fill="none" stroke="var(--muted)" strokeOpacity=".6" strokeWidth="1.5" />}
        {xy.map((p, i) => (
          <g key={i}>
            <title>{`${points[i]!.label}: ${fmtScore(points[i]!.score)}, ${ASSIST_NOTE[points[i]!.assistance]}, ${fmtDate(points[i]!.at)}`}</title>
            <Marker kind={points[i]!.assistance} x={p.x} y={p.y} />
          </g>
        ))}
        {axis.map((a) => {
          const x = a.anchor === 'start' ? PAD.l : a.anchor === 'end' ? w - PAD.r : (PAD.l + w - PAD.r) / 2;
          return <text key={a.index} x={x} y={H - 10} textAnchor={a.anchor} fill="var(--muted)" fontSize="11">{a.text}</text>;
        })}
      </svg>
      <Legend kinds={kinds} />
      <details className="chart-data">
        <summary className="small">Show data ({points.length})</summary>
        <table className="comp">
          <thead><tr><th>{dataLabel}</th><th>Date</th><th>Score</th><th>Assistance</th></tr></thead>
          <tbody>
            {points.map((p, i) => <tr key={i}><td>{p.label}</td><td>{fmtDate(p.at)}</td><td>{fmtScore(p.score)}</td><td>{ASSIST_LABEL[p.assistance]}</td></tr>)}
          </tbody>
        </table>
      </details>
    </div>
  );
}
