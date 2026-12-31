// A small hand-written line chart (SVG), sized to its box with a ResizeObserver.
// One y-axis only. Hover with a mouse, tap on a phone, or use the arrow keys to read a point.
//
//   <LineChart points={trend} series={[{ key: 'clicks', label: 'Clicks', get: (p) => p.gsc_28?.clicks }]}
//              ariaLabel="Google clicks per report" />
//
// points: [{ date: 'YYYY-MM-DD', … }] oldest first. Points sit on a time line, so a gap of weeks looks like one.
// series: [{ key, label, get(point) → number|null }] (at most 3; colours are fixed by order).
// invert: true puts small numbers at the top (Google position: 1 is best).
// A missing value is skipped; the line bridges it with a dashed segment and the tooltip says so.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cx, fmtDate, fmtNum, toDate } from '../../ui';

// Checked with the dataviz palette validator (light surface): navy-500, orange, aqua.
export const SERIES_COLORS = ['#3f47b8', '#f47230', '#00b894'];

const GRID = '#e2e8f0';   // slate-200
const INK = '#64748b';    // slate-500 (axis text)
const INK_STRONG = '#334155'; // slate-700 (end values)

function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const set = () => setWidth(Math.round(el.getBoundingClientRect().width));
    set();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', set);
      return () => window.removeEventListener('resize', set);
    }
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}

/** Rounded axis range and tick values around the data. */
function niceScale(values, { zero, integer, floor, count = 4 }) {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (zero) min = Math.min(0, min);
  if (min === max) {
    const pad = Math.abs(max) * 0.2 || 1;
    max += pad;
    if (!zero) min -= pad;
  }
  let step = niceStep(max - min, count);
  if (integer && step < 1) step = 1;
  if (integer && !Number.isInteger(step)) step = Math.ceil(step);
  let lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  if (floor !== undefined && lo < floor) lo = floor;
  const ticks = [];
  for (let v = lo; v <= hi + step / 1000; v += step) ticks.push(Number(v.toFixed(6)));
  if (ticks[ticks.length - 1] < hi) ticks.push(hi);
  return { lo, hi: Math.max(hi, lo + step / 2), ticks };
}

/** Short axis numbers: 31,700 → "31.7k"; 6.5 stays "6.5". */
function axisText(v) {
  const a = Math.abs(v);
  if (a >= 100000) return `${fmtNum(Math.round(v / 1000))}k`;
  if (a >= 1000) return `${Number((v / 1000).toFixed(1))}k`;
  return Number.isInteger(v) ? fmtNum(v) : String(Number(v.toFixed(1)));
}

const shortDay = (d) => fmtDate(d, { year: false, fallback: '' });

export default function LineChart({
  points, series, height = 220, invert = false, zero = !invert, integer = !invert, floor,
  format = (v) => fmtNum(v), ariaLabel, missingText = 'not read that week', tooltipExtra, className,
}) {
  const wrap = useRef(null);
  const width = useWidth(wrap);
  const liveId = useId();
  const [active, setActive] = useState(null);
  const tipRef = useRef(null);
  const [tipW, setTipW] = useState(190);
  useLayoutEffect(() => {
    if (active !== null && tipRef.current) {
      const w = Math.ceil(tipRef.current.getBoundingClientRect().width);
      if (w && w !== tipW) setTipW(w);
    }
  });

  const list = Array.isArray(points) ? points : [];
  const lines = (series || []).slice(0, SERIES_COLORS.length).map((s, i) => ({ ...s, color: s.color || SERIES_COLORS[i] }));

  const values = list.map((p) => lines.map((s) => {
    const v = s.get(p);
    return v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  }));
  const all = values.flat().filter((v) => v !== null);

  // Keep the selected point valid if the data changes.
  useEffect(() => { setActive((a) => (a !== null && a >= list.length ? null : a)); }, [list.length]);

  if (!all.length) {
    return (
      <div className={cx('flex items-center justify-center rounded-xl border border-dashed border-slate-300 text-[15px] text-slate-500', className)}
        style={{ height }}>
        Not available yet
      </div>
    );
  }

  const scale = niceScale(all, { zero, integer, floor });
  const tickLabels = scale.ticks.map(axisText);
  const endLabels = lines.map((s, si) => {
    for (let i = list.length - 1; i >= 0; i -= 1) if (values[i][si] !== null) return { i, text: format(values[i][si]) };
    return null;
  });
  const longestTick = Math.max(...tickLabels.map((t) => t.length));
  const longestEnd = Math.max(0, ...endLabels.map((e) => (e ? e.text.length : 0)));
  const m = { top: 14, right: 14 + longestEnd * 7.5, bottom: 30, left: 12 + longestTick * 7.5 };
  const plotW = Math.max(40, width - m.left - m.right);
  const plotH = Math.max(40, height - m.top - m.bottom);

  const times = list.map((p) => toDate(p.date)?.getTime() ?? null);
  const tMin = Math.min(...times.filter((t) => t !== null));
  const tMax = Math.max(...times.filter((t) => t !== null));
  const xAt = (i) => {
    const t = times[i];
    if (t === null || tMax === tMin) return m.left + (list.length > 1 ? (i / (list.length - 1)) * plotW : plotW / 2);
    return m.left + ((t - tMin) / (tMax - tMin)) * plotW;
  };
  const yAt = (v) => {
    const f = (v - scale.lo) / (scale.hi - scale.lo);
    return m.top + (invert ? f : 1 - f) * plotH;
  };
  const xs = list.map((_, i) => xAt(i));

  // Paths: solid between neighbouring points, dashed across a missing one.
  const paths = lines.map((s, si) => {
    let solid = '';
    let dashed = '';
    let prev = null;
    for (let i = 0; i < list.length; i += 1) {
      const v = values[i][si];
      if (v === null) continue;
      const pt = `${xs[i].toFixed(1)},${yAt(v).toFixed(1)}`;
      if (prev === null) solid += `M${pt}`;
      else if (prev.i === i - 1) solid += `L${pt}`;
      else { dashed += `M${prev.pt}L${pt}`; solid += `M${pt}`; }
      prev = { i, pt };
    }
    return { solid, dashed };
  });

  // Date labels along the bottom: the newest and the oldest first, then any others that fit
  // (newest first) without touching a label already placed.
  const xLabels = [];
  const order = list.length > 1 ? [list.length - 1, 0] : [0];
  for (let i = list.length - 2; i >= 1; i -= 1) order.push(i);
  order.forEach((i) => {
    if (xLabels.every((j) => Math.abs(xs[j] - xs[i]) >= 58)) xLabels.push(i);
  });

  // Values at the line ends, pushed apart so they never overlap.
  const ends = endLabels.map((e, si) => (e ? { si, y: yAt(values[e.i][si]), x: xs[e.i], text: e.text } : null)).filter(Boolean)
    .sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k += 1) if (ends[k].y - ends[k - 1].y < 15) ends[k].y = ends[k - 1].y + 15;

  const pick = (clientX) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return;
    const x = clientX - box.left;
    let best = 0;
    for (let i = 1; i < xs.length; i += 1) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
    setActive(best);
  };
  const onKey = (e) => {
    if (!list.length) return;
    let next = null;
    if (e.key === 'ArrowRight') next = active === null ? list.length - 1 : Math.min(list.length - 1, active + 1);
    if (e.key === 'ArrowLeft') next = active === null ? list.length - 1 : Math.max(0, active - 1);
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = list.length - 1;
    if (e.key === 'Escape') { setActive(null); return; }
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  const a = active !== null && active < list.length ? active : null;
  const activeWords = a === null ? '' : `${fmtDate(list[a].date)}: ${lines.map((s, si) => `${s.label} ${values[a][si] === null ? missingText : format(values[a][si])}`).join(', ')}`;
  // Tooltip beside the point, on whichever side has room; centred and kept inside the box otherwise.
  let tipX = 0;
  if (a !== null) {
    if (xs[a] + 12 + tipW <= width) tipX = xs[a] + 12;
    else if (xs[a] - 12 - tipW >= 0) tipX = xs[a] - 12 - tipW;
    else tipX = Math.max(0, Math.min(width - tipW, xs[a] - tipW / 2));
  }

  return (
    <div className={cx('relative select-none', className)}>
      {lines.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700" aria-label="What each line shows">
          {lines.map((s) => (
            <li key={s.key} className="inline-flex items-center gap-1.5">
              <svg width="18" height="10" aria-hidden="true"><line x1="1" y1="5" x2="17" y2="5" stroke={s.color} strokeWidth="2.5" strokeLinecap="round" /><circle cx="9" cy="5" r="3.5" fill={s.color} stroke="#fff" strokeWidth="1.5" /></svg>
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div ref={wrap} tabIndex={0} role="group"
        aria-label={`${ariaLabel || 'Chart'}. Use the left and right arrow keys to read each report.`}
        aria-describedby={liveId}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
        style={{ height, touchAction: 'pan-y' }}>
        {width > 0 && (
          <svg width={width} height={height} className="block overflow-visible" aria-hidden="true">
            {scale.ticks.map((t, i) => (
              <g key={t}>
                <line x1={m.left} x2={m.left + plotW} y1={yAt(t)} y2={yAt(t)} stroke={GRID} strokeWidth="1" shapeRendering="crispEdges" />
                <text x={m.left - 8} y={yAt(t)} dy="0.35em" textAnchor="end" fontSize="12" fill={INK}>{tickLabels[i]}</text>
              </g>
            ))}
            {xLabels.map((i) => (
              <text key={i} x={xs[i]} y={height - 8} textAnchor={xs[i] < m.left + 24 ? 'start' : xs[i] > m.left + plotW - 24 ? 'end' : 'middle'}
                fontSize="12" fill={INK}>{shortDay(list[i].date)}</text>
            ))}
            {a !== null && (
              <line x1={xs[a]} x2={xs[a]} y1={m.top} y2={m.top + plotH} stroke="#94a3b8" strokeWidth="1" shapeRendering="crispEdges" />
            )}
            {lines.map((s, si) => (
              <g key={s.key}>
                {paths[si].dashed && <path d={paths[si].dashed} fill="none" stroke={s.color} strokeWidth="2" strokeDasharray="5 5" strokeLinecap="round" opacity="0.7" />}
                <path d={paths[si].solid} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                {list.map((p, i) => (values[i][si] === null ? null : (
                  <circle key={i} cx={xs[i]} cy={yAt(values[i][si])} r={a === i ? 6 : 4} fill={s.color} stroke="#fff" strokeWidth="2" />
                )))}
              </g>
            ))}
            {ends.map((e) => (
              <text key={e.si} x={m.left + plotW + 8} y={e.y} dy="0.35em" fontSize="12" fontWeight="600" fill={INK_STRONG}>{e.text}</text>
            ))}
            <rect x={0} y={0} width={width} height={height} fill="transparent"
              onPointerMove={(e) => { if (e.pointerType === 'mouse') pick(e.clientX); }}
              onPointerDown={(e) => pick(e.clientX)}
              onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null); }}
              style={{ cursor: 'crosshair' }} />
          </svg>
        )}
        {a !== null && width > 0 && (
          <div ref={tipRef} className="pointer-events-none absolute z-10 w-max max-w-[15rem] rounded-xl bg-white px-3 py-2 text-sm shadow-lg ring-1 ring-slate-200"
            style={{ top: 4, left: tipX }}>
            <div className="font-semibold text-slate-900">Report of {fmtDate(list[a].date, { weekday: true })}</div>
            <ul className="mt-1 space-y-0.5">
              {lines.map((s, si) => (
                <li key={s.key} className="flex items-center gap-2 text-slate-700">
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
                  <span>{s.label}:</span>
                  <span className="tabular font-semibold text-slate-900">{values[a][si] === null ? missingText : format(values[a][si])}</span>
                </li>
              ))}
            </ul>
            {tooltipExtra && tooltipExtra(list[a]) && <div className="mt-1 text-[13px] text-slate-500">{tooltipExtra(list[a])}</div>}
          </div>
        )}
      </div>
      <p id={liveId} className="sr-only" aria-live="polite">{activeWords}</p>
    </div>
  );
}
